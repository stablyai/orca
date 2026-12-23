import { realpath } from 'node:fs/promises'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { CodexSessionResumeCoordinator } from '../../../codex/history/resume/codex-session-resume-coordinator'
import {
  localAgentSessionExecutionNamespace,
  type AgentSessionClaimSigner
} from '../../agent-session/ownership/agent-session-claim-identity'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { AgentSessionResumeClaims, ResumedAgentSession } from './agent-session-resume-claims'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'

export type RuntimeCodexResumeHost = {
  runtime: Parameters<typeof startedMainTerminalSurfaces>[0]
  getLocalProvider: () => IPtyProvider | null
  getClaimSigner: () => AgentSessionClaimSigner
  getResumeClaims: () => AgentSessionResumeClaims
  getPtysById: () => ReadonlyMap<string, { ptyId: string; connected?: boolean }>
  getAgentRowsForProviderSession: (
    agent: 'codex',
    providerSession: ResumedAgentSession['providerSession']
  ) => readonly {
    paneSleep?: unknown
    paneKey: string
    worktreeId?: string | null
    providerSession?: ResumedAgentSession['providerSession']
  }[]
  paneHoldsSession: (paneKey: string) => boolean
  checkHookAgentPresence: (paneKey: string, timeoutMs: number) => Promise<unknown>
}

export function createRuntimeCodexResumeCoordinator(
  host: RuntimeCodexResumeHost
): CodexSessionResumeCoordinator {
  return new CodexSessionResumeCoordinator({
    getProvider: () => host.getLocalProvider(),
    claimFor: (canonicalWorktreeId, providerSession, codexHome) =>
      host.getClaimSigner().createClaim({
        namespace: {
          ...localAgentSessionExecutionNamespace('codex'),
          providerRoot: `codex-home:${codexHome}`
        },
        identity: { agent: 'codex', providerSession },
        canonicalWorktreeId
      }),
    ownerPane: (owner) => {
      const surfaces = startedMainTerminalSurfaces(host.runtime)
      const pane = parsePaneKey(owner.paneKey ?? '')
      if (
        !surfaces ||
        !pane ||
        !owner.ptyId ||
        !owner.workspaceId ||
        !surfaces.ownsWorkspace(owner.workspaceId)
      ) {
        return { kind: 'unknown' }
      }
      const binding = surfaces.paneOf(pane.tabId, pane.leafId)
      if (!binding) {
        return { kind: 'absent' }
      }
      if (!binding.ptyId) {
        return { kind: 'unbound' }
      }
      if (binding.ptyId !== owner.ptyId) {
        return binding.starting ? { kind: 'unknown' } : { kind: 'absent' }
      }
      const pty = host.getPtysById().get(owner.ptyId)
      return {
        kind: 'bound',
        connected: Boolean(!binding.hasStatus && pty?.ptyId === owner.ptyId && pty.connected)
      }
    },
    findPaneOwner: async (args) => {
      const session = { agent: 'codex' as const, providerSession: args.providerSession }
      const held = host.getResumeClaims().owner(session)
      if (
        held &&
        held.paneKey !== args.ownPaneKey &&
        held.providerSession.transcriptPath &&
        args.providerSession.transcriptPath &&
        normalizeRuntimePathForComparison(held.providerSession.transcriptPath) ===
          normalizeRuntimePathForComparison(args.providerSession.transcriptPath)
      ) {
        return { executionHostId: 'local', paneKey: held.paneKey }
      }
      for (const row of host.getAgentRowsForProviderSession('codex', args.providerSession)) {
        if (
          row.paneSleep ||
          row.paneKey === args.ownPaneKey ||
          !host.paneHoldsSession(row.paneKey) ||
          !row.providerSession?.transcriptPath ||
          !args.providerSession.transcriptPath ||
          normalizeRuntimePathForComparison(row.providerSession.transcriptPath) !==
            normalizeRuntimePathForComparison(args.providerSession.transcriptPath)
        ) {
          continue
        }
        const presence = await host.checkHookAgentPresence(row.paneKey, 0).catch(() => null)
        if (presence !== 'exited') {
          return {
            executionHostId: 'local',
            paneKey: row.paneKey,
            ...(row.worktreeId ? { workspaceId: row.worktreeId } : {})
          }
        }
      }
      return null
    }
  })
}

export async function createRuntimeCodexSessionResumeClaim(
  signer: AgentSessionClaimSigner,
  codexHome: string,
  providerSession: ResumedAgentSession['providerSession'],
  canonicalWorktreeId: string
) {
  const home = normalizeRuntimePathForComparison(await realpath(codexHome))
  return signer.createClaim({
    namespace: {
      ...localAgentSessionExecutionNamespace('codex'),
      providerRoot: `codex-home:${home}`
    },
    identity: { agent: 'codex', providerSession },
    canonicalWorktreeId
  })
}
