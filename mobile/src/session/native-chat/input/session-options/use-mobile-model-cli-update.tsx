import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  AGENT_CLI_MODEL_REQUIREMENT_AGENTS,
  AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY,
  isAgentCliUpdateAgent
} from '../../../../../../src/shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  agentCliUpdateBusy,
  agentCliUpdateOfferedRow,
  type AgentCliUpdateRun
} from '../../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { parseExecutionHostId } from '../../../../../../src/shared/execution-host/execution-host'
import type { SessionOptionsSurface } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  modelCliUpdateFacts,
  resolveModelCliUpdatePrompt
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-model-cli-update'
import { agentCliUpdatesCheck } from '../../../../host-screen/identity/updates/agent-cli-update-operations'
import {
  HostAgentCliUpdateFailureSheet,
  hostAgentCliUpdateFailure,
  type HostAgentCliUpdateFailure
} from '../../../../host-screen/identity/updates/HostAgentCliUpdateFailureSheet'
import {
  runHostAgentCliUpdate,
  useHostAgentCliUpdates
} from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import { hostOrcaUpdateKey } from '../../../../host-screen/identity/updates/host-orca-update-transport'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import { useMobileCopyFeedback } from '../../../../platform/clipboard/use-mobile-copy-feedback'
import { triggerError, triggerSelection } from '../../../../platform/haptics/haptics'
import { defineHostQuery, useHostQuery } from '../../../../query/host-query'
import { hostQueryKey } from '../../../../query/host-query-key'
import { hostConnectionEpoch } from '../../../../query/host-status-query'
import { useOptionalRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { WorkspaceServerContext } from '../../../../worktree/execution-hosts/workspace-server-context'
import { MobileNativeChatNoticeContext } from '../../transcript/notices/mobile-native-chat-notice-context'
import type { resolvePickerLists } from './MobileNativeChatHarnessSwitchSection'
import { MobileNativeChatModelCliUpdateRow } from './MobileNativeChatModelCliUpdateRow'
import type { MobileHarnessSwitchPickerContext } from './use-mobile-harness-switch-picker'

// One agent's CLI on the computer (or the server behind it) that runs the chat. An open list reads it
// again on a reconnect, a return to the app and a finish, whoever updated; a closed one next time it opens.
const modelCliQuery = defineHostQuery({
  family: 'agentCliUpdate.check',
  fetch: async (client, _target, { agent }: { agent: string }) => {
    const epoch = hostConnectionEpoch(client)
    const { updates, channelLags, current, installed } = agentCliUpdatesCheck.interpret(
      await agentCliUpdatesCheck.request(
        client,
        { agents: [agent], refreshModelList: true },
        { timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS }
      )
    )
    const offer = updates.find((entry) => entry.agent === agent)
    return {
      agent,
      epoch,
      offer,
      installed:
        offer?.installedVersion ?? (isAgentCliUpdateAgent(agent) ? installed?.[agent] : undefined),
      channelLag: channelLags?.find((entry) => entry.agent === agent),
      current: current?.some((entry) => entry === agent) === true
    }
  },
  staleTime: 10_000,
  refetchOnWindowFocus: true,
  signal: {
    events: ['agentCliUpdateFinished'],
    // The computer sends its own finishes only, never a server's behind it.
    matches: (event, { exec }, key) =>
      event.type === 'agentCliUpdateFinished' && exec === 'local' && key?.[4].agent === event.agent
  }
})
type ModelCliAnswer = Awaited<ReturnType<typeof modelCliQuery.fetch>>

const installedVersion = (answer: ModelCliAnswer | null | undefined) =>
  (answer?.offer ?? answer?.channelLag)?.installedVersion

/** The CLI an open list's models depend on, where it is the user's own; `cli` is null while there is none. */
export function useOwnModelCli(
  selectedAgent: string | null,
  listShown: boolean,
  context: Omit<MobileHarnessSwitchPickerContext, 'hostCapabilities'> | null | undefined
) {
  const supported = useOptionalRouteCapability(AGENT_CLI_UPDATE_MOBILE_RUNTIME_CAPABILITY)
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const executionHost = parseExecutionHostId(exec)
  // A teammate's shared agent runs on their computer, and an SSH workspace's elsewhere too.
  const own =
    supported &&
    context?.worktreeId.startsWith('shared:') === false &&
    executionHost !== null &&
    executionHost.kind !== 'ssh'
  const cli =
    (listShown &&
      own &&
      AGENT_CLI_MODEL_REQUIREMENT_AGENTS.find((agent) => agent === selectedAgent)) ||
    null
  const hostId = context?.hostId ?? ''
  const runKey =
    executionHost?.kind === 'runtime' ? hostOrcaUpdateKey(hostId, executionHost.id) : hostId
  const client = context?.client ?? null
  const online = context?.connected === true && client !== null
  return { cli, hostId, exec, runKey, client, online }
}

/** Its last answer, and whether that still holds on this connection; not read while its update runs. */
export function useModelCliAnswer(
  { cli, hostId, exec, client, online }: ReturnType<typeof useOwnModelCli>,
  busy: boolean,
  /** False keeps the last answer without asking, for a card nobody sees. */
  reads = true
) {
  const queryClient = useQueryClient()
  const input = { agent: cli ?? '' }
  const query = useHostQuery(modelCliQuery, { hostId, client }, { exec }, input, {
    enabled: cli !== null && online && !busy && reads
  })
  // Once its run ends, an answer from before it is read again.
  useEffect(() => {
    if (busy) {
      const queryKey = hostQueryKey(hostId, modelCliQuery.family, { exec }, { agent: cli ?? '' })
      // Every card and the list share this answer; the first marks it for all.
      if (queryClient.getQueryState(queryKey)?.isInvalidated === false) {
        void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
      }
    }
  }, [busy, cli, exec, hostId, queryClient])
  const answer = cli ? query.data : undefined
  const refused = query.isError && !query.isFetching
  const confirmed =
    online &&
    client !== null &&
    query.isSuccess &&
    !query.isFetching &&
    answer?.epoch === hostConnectionEpoch(client)
  return { answer, refused, confirmed }
}

/**
 * Whether another version is installed than the list was read from, whoever updated it. An update keeps
 * its row until its models are listed; a command the computer withdrew goes at once.
 */
function landingOf(
  held: ModelCliAnswer,
  { answer, refused, confirmed }: ReturnType<typeof useModelCliAnswer>,
  run: AgentCliUpdateRun | null,
  updated: boolean
): 'awaits-list' | 'withdrawn' | null {
  const installed = installedVersion(answer)
  const runnable = held.offer?.runnable === true
  const landed = confirmed
    ? installed
      ? installed !== installedVersion(held)
      : answer?.current || !run || !runnable
    : refused && updated
  if (!landed) {
    return null
  }
  return runnable && (installed || answer?.current || updated) ? 'awaits-list' : 'withdrawn'
}

/** What is known of that CLI, and what became of its update. */
function useModelCliState(
  own: ReturnType<typeof useOwnModelCli>,
  relist: SessionOptionsSurface['demandModelCatalog']
) {
  const { cli, runKey } = own
  const host = useHostAgentCliUpdates(cli && runKey)
  const run = (cli && host.runs[cli]) || null
  const busy = agentCliUpdateBusy({ run })
  const reading = useModelCliAnswer(own, busy)
  const { answer, refused, confirmed } = reading
  // The last answer that held: greyed until it is confirmed again, and what an update is told by.
  const [kept, setHeld] = useState<ModelCliAnswer | null>(null)
  const held = kept?.agent === cli ? kept : null
  const updated = cli !== null && !run && host.updated?.[cli] === true
  const installed = installedVersion(answer)
  const landing = held && !busy ? landingOf(held, reading, run, updated) : null
  const landed = landing !== null
  if (answer && confirmed && installed && !landed && held !== answer) {
    setHeld(answer)
  } else if (held && landing === 'withdrawn' && installedVersion(held)) {
    setHeld({ ...held, offer: undefined, channelLag: undefined })
  }
  useEffect(() => {
    if (landed) {
      relist?.({ onListed: () => setHeld(null) })
    }
  }, [landed, relist])

  const known = held ?? (run && answer)
  const offer = known?.offer ?? (run && host.updates.find((entry) => entry.agent === cli)) ?? null
  const live =
    cli && (landed ? landing === 'awaits-list' : run || !refused)
      ? agentCliUpdateOfferedRow({ agent: cli, update: offer, run })
      : null
  const channelLag = (confirmed ? answer : known)?.channelLag
  const shown = live && modelCliUpdateFacts({ ...live, channelLag })
  const settling = landed || (updated && !confirmed)
  const facts = shown && settling ? { ...shown, phase: 'running' as const } : shown
  return { facts, live, confirmed, offered: answer?.offer }
}

/** The row and failure sheet for the user's own CLI behind an open model list. */
export function useMobileModelCliUpdate(args: {
  lists: ReturnType<typeof resolvePickerLists>
  listShown: boolean
  context: MobileHarnessSwitchPickerContext | null | undefined
  relist: SessionOptionsSurface['demandModelCatalog']
  /** The failure sheet, which took the picker's place, was dismissed. */
  onDismissed: () => void
}) {
  const { lists, onDismissed } = args
  const t = useMobileTranslation()
  const server = useContext(WorkspaceServerContext)
  const notice = useContext(MobileNativeChatNoticeContext)
  const { copyText, copiedText, copyAnnouncement } = useMobileCopyFeedback()
  const own = useOwnModelCli(lists.selectedAgent, args.listShown, args.context)
  const { cli, client, online, runKey } = own
  const { facts, live, confirmed, offered } = useModelCliState(own, args.relist)

  const choices = lists.model?.kind.type === 'select' ? lists.model.kind.choices : null
  const listsModels = Boolean(facts)
  const listed = useMemo(
    () => (listsModels && choices ? new Set(choices.map((choice) => choice.value)) : null),
    [listsModels, choices]
  )
  // iOS presents one sheet at a time, so the failure shows once the picker has closed, and the reverse.
  const [failed, setFailed] = useState<{
    view: HostAgentCliUpdateFailure
    run: AgentCliUpdateRun | null
    runKey: string
    release: string | undefined
    hostName: string
  } | null>(null)
  const [failureShown, setFailureShown] = useState(false)
  const retried = useRef(false)
  const shownRef = useRef(false)
  useEffect(() => {
    shownRef.current = cli !== null
    return () => {
      shownRef.current = false
    }
  }, [cli])
  const start = (): void => {
    if (client && cli && confirmed && offered) {
      triggerSelection()
      void runHostAgentCliUpdate(runKey, client, cli, offered).then((failed) => {
        if (failed && shownRef.current) {
          triggerError()
        }
      })
    }
  }
  const copy = (command: string): void => {
    void copyText(command, () =>
      notice.toast?.(t('host.updates.commandNotCopied', 'Couldn’t copy the command'))
    )
  }
  const hostName =
    notice.hostName || server?.name?.trim() || t('chat.pairedServerAsk.thisServer', 'this server')
  const retryable = offered?.runnable === true
  // The picker can move on under the sheet, which then only shows what its own run printed.
  const sameFailure =
    failed !== null &&
    failed.runKey === runKey &&
    failed.view.agent === cli &&
    failed.run === live?.run &&
    failed.release === offered?.latestVersion
  const openFailure = (): void => {
    const view = hostAgentCliUpdateFailure(live ?? undefined)
    if (view && live) {
      const release = live.update?.latestVersion
      setFailed({ view, run: live.run, runKey, release, hostName })
    }
  }
  return {
    /** Under the models `query` leaves, or null while they need no newer CLI. */
    row: (search: string): React.JSX.Element | null => {
      const match = facts && listed && resolveModelCliUpdatePrompt(facts, listed, search)
      return facts && match ? (
        <MobileNativeChatModelCliUpdateRow
          {...{ match, facts, hostName, online, confirmed, retryable, copiedText }}
          onStart={start}
          onCopy={copy}
          onOpenFailure={openFailure}
        />
      ) : null
    },
    /** The picker keeps its page but steps aside for the failure sheet. */
    coversPicker: failed !== null,
    /** Call once the picker has closed; true when the failure sheet takes its place. */
    followsPicker: (): boolean => {
      setFailureShown(failed !== null)
      return failed !== null
    },
    sheet: (
      <>
        {copyAnnouncement}
        <HostAgentCliUpdateFailureSheet
          failure={
            failed && failureShown ? { ...failed.view, retryable: retryable && sameFailure } : null
          }
          hostName={failed?.hostName ?? hostName}
          online={confirmed}
          onClose={() => setFailureShown(false)}
          onAfterClose={() => {
            setFailed(null)
            if (!retried.current) {
              onDismissed()
            }
            retried.current = false
          }}
          copiedCommand={copiedText}
          onCopy={copy}
          onTryAgain={() => {
            retried.current = true
            setFailureShown(false)
            start()
          }}
        />
      </>
    )
  }
}
