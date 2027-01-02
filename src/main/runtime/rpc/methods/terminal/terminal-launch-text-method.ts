import { TerminalLaunchText } from '#shared/rpc-contract/terminal/terminal-launch-text-params'
import { defineMethod } from '../../core'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { deliverTerminalAgentLaunchPrompt } from '../agent-launch/agent-launch-terminal-prompt'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { assertTerminalInputWithinLimitWithYield } from '../../../terminal/input/terminal-send-payload'

// One automatic first body per launched process, even if the view or response is lost.
const requestedIncarnations = new WeakMap<RuntimePtyWorktreeRecord, string>()

export const TERMINAL_LAUNCH_TEXT_METHODS = [
  defineMethod({
    name: 'terminal.deliverLaunchText',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalLaunchText,
    handler: async (params, context): Promise<{ delivered: boolean }> => {
      const { runtime, caller, signal } = context
      const refused = { delivered: false }
      if (!isPersonRpcCaller(context)) {
        return refused
      }
      const { records } = runtime.parts
      const local = 'ptyId' in params
      const pty = local
        ? caller?.kind === 'desktop' && records.isOwnerPtyId(params.ptyId)
          ? records.ptysById.get(params.ptyId)
          : undefined
        : records.getLivePtyForHandle(params.terminal)?.pty
      if (
        !pty?.connected ||
        pty.launchAgent !== 'gajae-code' ||
        !pty.incarnationId ||
        pty.launchIncarnationId !== pty.incarnationId ||
        !records.terminalRunFacts.read(pty.ptyId, pty.incarnationId).freshSpawn ||
        requestedIncarnations.get(pty) === pty.incarnationId
      ) {
        console.warn('[agent-launch] refused GJC launch text without a new live launch binding')
        return refused
      }
      requestedIncarnations.set(pty, pty.incarnationId)
      const handle = local ? records.issuePtyHandle(pty) : params.terminal
      const terminalCreation = { handle, ptyId: pty.ptyId, incarnationId: pty.incarnationId }
      await assertTerminalInputWithinLimitWithYield(params.text)
      const text = await runtime.parts.input.evaluateLaunchDraftPluginHook(
        pty.ptyId,
        params.text,
        'launch',
        params.submit
      )
      if (!text.allowed || signal?.aborted) {
        return refused
      }
      return {
        delivered: await deliverTerminalAgentLaunchPrompt({
          runtime,
          handle,
          terminalCreation,
          signal,
          agent: 'gajae-code',
          freshLaunch: true,
          text: text.text,
          inputSource: 'desktop',
          draft: !params.submit || !text.enter
        })
      }
    }
  })
]
