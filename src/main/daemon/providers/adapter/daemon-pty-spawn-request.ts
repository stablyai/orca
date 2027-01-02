import type { resolveDaemonPtyStartupBarrier } from './daemon-pty-startup-barrier-request'
import type { DaemonPtyEventRouting } from './daemon-pty-event-routing'
import {
  isDaemonRestartInFlight,
  LocalPtyProviderChangedError
} from '../lifecycle/daemon-restart-state'
import { isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import { isNodeXtermFastPathOn } from '../../emulation/xterm-fast-path-switch'
import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import type { CreateOrAttachReply } from './daemon-pty-provider-sequence'
import type { SpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { CUSTOM_CLI_AGENT_ID_ENV } from '#shared/agent-launch/custom-cli-agents'
import type {
  HistoryRecoveryContext,
  PendingDaemonSpawnOperation
} from './daemon-pty-adapter-options'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import { isDaemonGoneError } from '../../endpoint/identity/daemon-endpoint-errors'
import {
  CODEX_FULL_PATH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION,
  HISTORY_SEED_TRANSFER_PROTOCOL_VERSION,
  supportsPtyStartupIngress
} from '../../protocol/daemon-protocol-version'
import { restoreCodexShellFunctionBinary } from '#shared/agent-launch/startup/codex-shell-function-launch'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { CODEX_SHELL_FUNCTION_BINARY_ENV } from '#shared/shell/launch/agents/codex-shell-function'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import { isWindowsGitBashShell } from '#shared/shell/launch/windows-terminal-shell'
import { isWindowsGitBashShellPath } from '../../../pty/shell-startup/git-bash'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import { NdjsonLineTooLongError } from '#shared/json-stream/main-process-ndjson-framer'
import {
  iterateTerminalHistorySeedChunks,
  measureTerminalHistorySeed,
  TERMINAL_HISTORY_INLINE_SEED_CODE_UNITS
} from '../../history/seed-transfer/terminal-history-seed-chunks'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { resolveSafePtyDefaultCwd } from '../../../providers/working-directory/default-cwd'
import { isMissingWorkingDirectoryError } from '../../../providers/working-directory/validation'
import { resolveWindowsHostShellRequestAsync } from '../../../pty/shell-startup/windows-host-shell-request'

function daemonSpawnEnv({ env, envToDelete }: PtySpawnOptions): PtySpawnOptions['env'] {
  // A running daemon can inherit its own matching marker. Shadow it for the merge so that
  // clearing the marker via envToDelete leaves the profile's explicitly supplied folder alone.
  return env?.[CUSTOM_CLI_AGENT_ID_ENV] &&
    env.CODEX_HOME &&
    envToDelete?.includes('ORCA_CODEX_HOME')
    ? { ...env, ORCA_CODEX_HOME: '' }
    : env
}

/** Older draining daemons lack `__orca_codex_launch` and `ORCA_CODEX_BINARY` support; restore the literal path. */
function downgradeCodexShellFunctionForOlderDaemon(args: {
  protocolVersion: number
  command: string | undefined
  env: Record<string, string> | undefined
  shellOverride: string | undefined
  wslDistro: string | undefined
}): { command: string | undefined; env: Record<string, string> | undefined } {
  if (args.protocolVersion >= CODEX_FULL_PATH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION) {
    return { command: args.command, env: args.env }
  }
  const binary = args.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]
  if (!binary) {
    return { command: args.command, env: args.env }
  }
  const shell: 'posix' | 'powershell' =
    process.platform !== 'win32' ||
    Boolean(args.wslDistro) ||
    isWslShellName(args.shellOverride) ||
    isWindowsGitBashShell(args.shellOverride ?? '') ||
    isWindowsGitBashShellPath(args.shellOverride ?? '') ||
    binary.startsWith('/')
      ? 'posix'
      : 'powershell'
  const nextEnv = { ...args.env }
  delete nextEnv[CODEX_SHELL_FUNCTION_BINARY_ENV]
  const sequenced = nextEnv[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  if (sequenced) {
    nextEnv[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = restoreCodexShellFunctionBinary(
      sequenced,
      binary,
      shell
    )
  }
  return {
    command: args.command
      ? restoreCodexShellFunctionBinary(args.command, binary, shell)
      : args.command,
    env: nextEnv
  }
}

/** A daemon kept running across an update trusts `interactive` even for a claimed resume. */
function forwardedSpawnIntent(intent: SpawnIntent, claim: unknown): SpawnIntent {
  return intent === 'interactive' && claim !== undefined ? 'automatic-restore' : intent
}

export type DaemonPtySpawnContext = {
  minted: boolean
  opts: PtySpawnOptions
  operation: PendingDaemonSpawnOperation
  historyRecovery: HistoryRecoveryContext
  requestedSessionId: string
  attachOnly: boolean
  emulateLegacyAttachOnly: boolean
  sessionId: string
  wslDistro: string | undefined
  restoreInfo: ColdRestoreInfo | null
  /** The old rows on disk of a shell that still runs. */
  runningShellHistory: ColdRestoreInfo | null
  restoreSkippedForLiveSession: boolean
  effectiveCwd: string | undefined
  effectiveCols: number
  effectiveRows: number
  prepareShell(cwd: string | undefined): ReturnType<typeof resolveDaemonPtyStartupBarrier>
  shellReadyTimeoutMs: number | undefined
  historySeedSegments: readonly string[] | null
  detectColdRestore(options?: { ignoreCleanEnd?: boolean }): Promise<ColdRestoreInfo | null>
}

type SpawnRequestParts = {
  routing: Pick<DaemonPtyEventRouting, 'screenFirst'>
  client: DaemonClient
  closure: Pick<DaemonPtyClosure, 'adoptionClosed'>
  focusTracker: Pick<DaemonPtyFocusTracker, 'trackCreateOrAttach'>
}

/** Asks the daemon to create or attach a session, first handing it any recovered history. */
export class DaemonPtySpawnRequest {
  constructor(private readonly parts: SpawnRequestParts) {}

  async createOrAttachSpawn(
    context: DaemonPtySpawnContext,
    historySeedSegments: readonly string[] | null
  ): Promise<CreateOrAttachResult> {
    const shellRequest = context.attachOnly
      ? undefined
      : await resolveWindowsHostShellRequestAsync({
          shellOverride: context.opts.shellOverride,
          terminalWindowsPowerShellImplementation:
            context.opts.terminalWindowsPowerShellImplementation,
          env: context.opts.env
        })
    const requestCreateOrAttach = async (
      historySeed: string | undefined,
      historySeedTransferId: string | undefined
    ): Promise<CreateOrAttachReply> => {
      const { opts, shellReadySupported } = context.prepareShell(context.effectiveCwd)
      const { sessionId } = context
      if (isHostStoppingOrShuttingDown()) {
        throw new Error('Terminal startup canceled during shutdown')
      }
      if (this.parts.closure.adoptionClosed || isDaemonRestartInFlight()) {
        throw new LocalPtyProviderChangedError()
      }
      if (opts.signal?.aborted) {
        throw new Error('client_disconnected')
      }
      const baseEnv = daemonSpawnEnv(opts)
      const downgraded = context.attachOnly
        ? { command: undefined, env: baseEnv }
        : downgradeCodexShellFunctionForOlderDaemon({
            protocolVersion: this.parts.client.protocolVersion,
            command: opts.command,
            env: baseEnv,
            shellOverride: shellRequest?.shellOverride ?? opts.shellOverride,
            wslDistro: context.wslDistro ?? opts.terminalWindowsWslDistro ?? undefined
          })
      const payload = {
        sessionId: context.sessionId,
        xtermFastPath: isNodeXtermFastPathOn(),
        cols: context.effectiveCols,
        rows: context.effectiveRows,
        ...(!context.attachOnly && !context.restoreInfo && opts.cell ? { cell: opts.cell } : {}),
        cwd: context.effectiveCwd,
        env: downgraded.env,
        envToDelete: opts.envToDelete,
        command: downgraded.command,
        ...(!context.attachOnly && opts.startupNotice ? { startupNotice: opts.startupNotice } : {}),
        startupCommandDelivery: context.attachOnly ? undefined : opts.startupCommandDelivery,
        ...(!context.attachOnly && opts.userWroteCommand
          ? { userWroteCommand: true as const }
          : {}),
        launchAgent: context.attachOnly ? undefined : opts.launchAgent,
        ...(context.attachOnly && !context.emulateLegacyAttachOnly ? { attachOnly: true } : {}),
        shellOverride: shellRequest?.shellOverride,
        terminalShellArgs: context.attachOnly ? undefined : opts.terminalShellArgs,
        terminalWindowsWslDistro: context.attachOnly
          ? undefined
          : (context.wslDistro ?? opts.terminalWindowsWslDistro),
        terminalWindowsPowerShellImplementation:
          shellRequest?.terminalWindowsPowerShellImplementation,
        shellReadySupported: context.attachOnly ? false : shellReadySupported,
        ...(!context.attachOnly && context.shellReadyTimeoutMs !== undefined
          ? { shellReadyTimeoutMs: context.shellReadyTimeoutMs }
          : {}),
        ...(historySeed ? { historySeed } : {}),
        ...(historySeedTransferId ? { historySeedTransferId } : {}),
        ...(process.platform !== 'win32' && (historySeed || historySeedTransferId)
          ? { historySeedAfterContent: true }
          : {}),
        ...(supportsPtyStartupIngress(this.parts.client.protocolVersion) &&
        !context.attachOnly &&
        opts.startupIngress
          ? { startupIngress: opts.startupIngress }
          : {}),
        ...(!context.attachOnly && opts.spawnIntent
          ? { spawnIntent: forwardedSpawnIntent(opts.spawnIntent, opts.agentSessionEnsure) }
          : {}),
        ...(!context.attachOnly && opts.agentSessionEnsure
          ? { agentSessionEnsure: opts.agentSessionEnsure }
          : {})
      }
      // A reply settles only on the connection that carried its request.
      const answeringConnection = daemonConnectionOrdinal(this.parts.client)
      const request = () =>
        opts.signal
          ? this.parts.client.request<CreateOrAttachResult>(
              'createOrAttach',
              payload,
              undefined,
              opts.signal
            )
          : this.parts.client.request<CreateOrAttachResult>('createOrAttach', payload)
      const { routing, focusTracker } = this.parts
      const claim = !!opts.agentSessionEnsure
      const created = await focusTracker.trackCreateOrAttach(
        sessionId,
        opts.isNewSession || context.minted
          ? request
          : () => routing.screenFirst(sessionId, answeringConnection, request, claim)
      )
      return { ...created, answeringConnection }
    }

    let historySeedUnavailable = false
    const deliverSeedAndCreate = async (): Promise<CreateOrAttachResult> => {
      if (!historySeedSegments || historySeedSegments.length === 0) {
        return requestCreateOrAttach(undefined, undefined)
      }
      const codeUnits = historySeedSegments.reduce((sum, segment) => sum + segment.length, 0)
      if (codeUnits <= TERMINAL_HISTORY_INLINE_SEED_CODE_UNITS) {
        try {
          return await requestCreateOrAttach(historySeedSegments.join(''), undefined)
        } catch (error) {
          if (!(error instanceof NdjsonLineTooLongError)) {
            throw error
          }
          historySeedUnavailable = true
          return requestCreateOrAttach(undefined, undefined)
        }
      }
      if (this.parts.client.protocolVersion < HISTORY_SEED_TRANSFER_PROTOCOL_VERSION) {
        historySeedUnavailable = true
        return requestCreateOrAttach(undefined, undefined)
      }

      const metrics = measureTerminalHistorySeed(historySeedSegments)
      let transferId: string | undefined
      try {
        const started = await this.parts.client.request<{ transferId: string }>(
          'startHistorySeedTransfer',
          metrics
        )
        transferId = started.transferId
        let index = 0
        for (const data of iterateTerminalHistorySeedChunks(historySeedSegments)) {
          await this.parts.client.request('appendHistorySeedTransfer', { transferId, index, data })
          index += 1
        }
        await this.parts.client.request('finishHistorySeedTransfer', { transferId })
      } catch (error) {
        if (transferId) {
          await this.parts.client
            .request('abortHistorySeedTransfer', { transferId })
            .catch(() => {})
        }
        if (isDaemonGoneError(error)) {
          throw error
        }
        historySeedUnavailable = true
        return requestCreateOrAttach(undefined, undefined)
      }
      return requestCreateOrAttach(undefined, transferId)
    }
    const requestedCwd = context.opts.cwd ?? resolveSafePtyDefaultCwd()
    const result = await deliverSeedAndCreate().catch((error: unknown) => {
      const recovered = context.restoreInfo
      // Why: the folder a pane slept in can be deleted before it wakes; it then opens where it
      // was asked to, as it did before the folder was kept.
      if (
        !recovered ||
        context.effectiveCwd === requestedCwd ||
        !isMissingWorkingDirectoryError(error)
      ) {
        throw error
      }
      context.effectiveCwd = requestedCwd
      context.restoreInfo = { ...recovered, cwd: requestedCwd }
      return deliverSeedAndCreate()
    })
    return historySeedUnavailable && result.historySeeded === undefined
      ? { ...result, historySeeded: false }
      : result
  }
}
