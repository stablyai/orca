import { useContext, useEffect, useMemo, useState } from 'react'
import {
  AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY,
  isAgentCliUpdateAgent
} from '../../../../../../src/shared/agent-launch/installation/agent-cli-update'
import { agentCliUpdateBusy } from '../../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { parseExecutionHostId } from '../../../../../../src/shared/execution-host/execution-host'
import {
  modelCliUpdateFacts,
  type ModelCliUpdateFacts
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-model-cli-update'
import type { HostAgentCliUpdateFailure } from '../../../../host-screen/identity/updates/HostAgentCliUpdateFailureSheet'
import {
  checkHostAgentCliUpdate,
  runHostAgentCliUpdate,
  useHostAgentCliUpdates
} from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import { hostOrcaUpdateKey } from '../../../../host-screen/identity/updates/host-orca-update-transport'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import { triggerError, triggerSelection } from '../../../../platform/haptics/haptics'
import { useOptionalRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { WorkspaceServerContext } from '../../../../worktree/execution-hosts/workspace-server-context'
import { MobileNativeChatNoticeContext } from '../../transcript/notices/mobile-native-chat-notice-context'
import type { MobileHarnessSwitchPickerContext } from './use-mobile-harness-switch-picker'

export type MobileModelCliUpdate = ModelCliUpdateFacts & {
  online: boolean
  /** The computer the CLI is on. */
  hostName: string
  failure: HostAgentCliUpdateFailure | null
  start: () => void
}

/** The user's own CLI behind a model list, on the computer that runs the chat; null while the list needs no newer one. */
export function useMobileModelCliUpdate(args: {
  /** The agent whose models the list shows. */
  agent: string | null
  context: MobileHarnessSwitchPickerContext | null | undefined
  listShown: boolean
  relist: ((onListed: () => void) => void) | undefined
}): MobileModelCliUpdate | null {
  const { agent, context, listShown, relist } = args
  const t = useMobileTranslation()
  const supported = useOptionalRouteCapability(AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY)
  const executionHost = parseExecutionHostId(useWorkspaceExecutionHost() ?? 'local')
  const server = useContext(WorkspaceServerContext)
  const notice = useContext(MobileNativeChatNoticeContext)
  // A teammate's shared agent runs on their computer, which is not this person's to update.
  const own = supported && context && !context.worktreeId.startsWith('shared:')
  const hostKey = !own
    ? null
    : executionHost?.kind === 'local'
      ? context.hostId
      : executionHost?.kind === 'runtime'
        ? hostOrcaUpdateKey(context.hostId, executionHost.id)
        : null
  const cli = hostKey !== null && agent && isAgentCliUpdateAgent(agent) ? agent : null
  const client = context?.client ?? null
  const online = context?.connected === true && client !== null

  useEffect(() => {
    if (listShown && online && client && hostKey !== null && cli) {
      checkHostAgentCliUpdate(hostKey, client, cli)
    }
  }, [listShown, online, client, hostKey, cli])

  const host = useHostAgentCliUpdates(hostKey ?? '')
  const run = (cli && host.runs[cli]) || null
  const current = useMemo(
    () =>
      cli
        ? modelCliUpdateFacts({
            update: host.updates.find((entry) => entry.agent === cli) ?? null,
            channelLag: host.channelLags?.find((entry) => entry.agent === cli),
            run
          })
        : undefined,
    [cli, host.updates, host.channelLags, run]
  )
  // A landed update leaves the store before its models are listed, so the running row stays until they are.
  const [held, setHeld] = useState<ModelCliUpdateFacts | null>(null)
  const busy = agentCliUpdateBusy({ run })
  if (held && (held.agent !== cli || run?.phase === 'failed')) {
    setHeld(null)
  } else if (!held && busy && current) {
    setHeld(current)
  }
  const landed = held !== null && !busy
  useEffect(() => {
    if (landed) {
      relist?.(() => setHeld((latest) => (latest === held ? null : latest)))
    }
  }, [landed, held, relist])

  const facts = held ?? current
  if (!facts || hostKey === null || !cli) {
    return null
  }
  return {
    ...facts,
    online,
    hostName:
      notice.hostName ||
      server?.name?.trim() ||
      t('chat.pairedServerAsk.thisServer', 'this server'),
    failure:
      run?.phase === 'failed'
        ? {
            agent: cli,
            output: run.output,
            ...(run.command ? { command: run.command } : {}),
            retryable: facts.runnable
          }
        : null,
    start: () => {
      if (client) {
        triggerSelection()
        void runHostAgentCliUpdate(hostKey, client, cli).then((failed) => {
          if (failed) {
            triggerError()
          }
        })
      }
    }
  }
}
