import { useLayoutEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalFollowUpTarget } from '../../../../src/shared/rpc-contract/terminal/terminal-handle-params'
import { readTerminalSendAcknowledgment } from '../../../../src/shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteShown } from '../../navigation/route-shown'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import {
  nativeChatTerminalOutputRead,
  nativeChatTerminalWrite
} from '../../terminal/session/mobile-session-terminal-operations'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { runRpcOperation } from '../../transport/rpc/rpc-operation'
import type { MobileSessionTab } from '../tabs/mobile-session-tabs'
import type { MobileNativeChatImageSource } from './visual/mobile-native-chat-image-preview'

type Target = { terminal: string; followUpTarget: TerminalFollowUpTarget }

type FollowUpDraft = { text: string; sending?: boolean; notice?: string }

// Keep the workspace's unsent text across tab switches, outside native Chat's offline queue.
export function useMobileFollowUpDrafts() {
  const [drafts, setDrafts] = useState(() => new Map<string, FollowUpDraft>())
  return {
    drafts,
    update: (key: string, draft: FollowUpDraft) => {
      setDrafts((previous) => {
        const next = new Map(previous)
        if (draft.text) {
          next.set(key, draft)
        } else {
          next.delete(key)
        }
        return next
      })
    }
  }
}

const readiness = defineHostQuery({
  family: 'terminal.follow-up',
  gcTime: 0,
  retry: false,
  fetch: async (
    client,
    _scope,
    { terminal, ...followUpTarget }: TerminalFollowUpTarget & { terminal: string }
  ) => {
    const result = await runRpcOperation(client, nativeChatTerminalOutputRead, {
      terminal,
      followUpTarget,
      limit: 1
    })
    return result.terminal.handle === terminal
      ? (result.followUpState ?? 'unavailable')
      : 'unavailable'
  }
})

export function MobileNativeChatFollowUp({
  followUps,
  tab,
  terminal,
  hostId,
  source,
  connected,
  clientId
}: {
  followUps: ReturnType<typeof useMobileFollowUpDrafts>
  clientId?: string | null
  tab?: MobileSessionTab | null
  terminal?: string | null
  hostId?: string
  source?: MobileNativeChatImageSource
  connected: boolean
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const current = tab?.type === 'terminal' && tab.terminal === terminal ? tab : null
  const reported = current?.agentStatus?.agentType
  const agent = reported === 'codex' ? 'codex' : reported === 'claude' ? 'claude' : null
  const sessionId = current?.agentStatus?.providerSession?.id
  const incarnationId = current?.incarnationId
  const unavailable = t(
    'session.nativeChatToggleAction.unavailable',
    'Read only. Cannot confirm the active Codex or Claude Code session or input access. Check the terminal.'
  )
  if (
    !current ||
    !clientId ||
    !hostId ||
    !source ||
    !terminal ||
    !sessionId ||
    !incarnationId ||
    !agent ||
    current?.agentStatus?.restoredUnconfirmed ||
    current?.agentStatus?.paneSleep
  ) {
    return (
      <View style={styles.root}>
        <Text style={styles.note}>{unavailable}</Text>
      </View>
    )
  }
  const key = JSON.stringify([
    hostId,
    exec,
    source.worktreeId,
    current.id,
    terminal,
    incarnationId,
    agent,
    sessionId
  ])
  return (
    <FollowUpField
      key={key}
      draftState={followUps.drafts.get(key)}
      updateDraft={(draft) => followUps.update(key, draft)}
      {...{ hostId, exec, source, connected, clientId, unavailable }}
      target={{ terminal, followUpTarget: { agent, sessionId, incarnationId } }}
    />
  )
}

function FollowUpField({
  draftState,
  updateDraft,
  hostId,
  exec,
  source,
  target,
  connected,
  clientId,
  unavailable
}: {
  draftState?: FollowUpDraft
  updateDraft: (draft: FollowUpDraft) => void
  clientId: string
  hostId: string
  exec: ExecutionHostId
  source: MobileNativeChatImageSource
  target: Target
  connected: boolean
  unavailable: string
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const shown = useRouteShown()
  const { client, worktreeId } = source
  const { data, isError, refetch } = useHostQuery(
    readiness,
    { hostId, client },
    { exec, worktree: worktreeId },
    { terminal: target.terminal, ...target.followUpTarget },
    {
      enabled: shown && connected,
      refetchInterval: 3000
    }
  )
  const { text: draft = '', sending = false, notice } = draftState ?? {}
  const pending = useRef(false)
  const active = useRef(false)
  const ready = shown && connected && !isError && data === 'ready'
  useLayoutEffect(() => {
    active.current = ready
    return () => {
      active.current = false
    }
  }, [ready, client])
  const message = draft.trim()
  const invalid = !!message && (message.length > 2000 || /^[!/]|\p{Cc}/u.test(message))
  const canSend = ready && !sending && !!message && !invalid
  const send = async () => {
    if (!active.current || !canSend || pending.current) {
      return
    }
    pending.current = true
    updateDraft({ text: draft, sending: true })
    let result: ReturnType<typeof readTerminalSendAcknowledgment> = 'unverifiable'
    try {
      const response = await nativeChatTerminalWrite.request(
        client,
        {
          terminal: target.terminal,
          client: { type: 'mobile', id: clientId },
          chatFollowUp: { ...target.followUpTarget, message }
        },
        { timeoutMs: 10000, budgetSpansConnect: true }
      )
      result = response.ok ? readTerminalSendAcknowledgment(response.result) : 'refused'
    } catch (error) {
      // A lost acknowledgment must never replay the user's message.
      result =
        isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
          ? 'unverifiable'
          : 'refused'
    } finally {
      pending.current = false
    }
    if (result === 'accepted') {
      updateDraft({ text: '' })
    } else {
      updateDraft({
        text: draft,
        notice:
          result === 'refused'
            ? t(
                'session.nativeChatToggleAction.refused',
                'Not sent. Check the active session and input on your Mac.'
              )
            : t(
                'session.nativeChatToggleAction.unknown',
                'Your message may still arrive or be partially entered. Check the conversation and input on your Mac before resending.'
              )
      })
    }
    if (result !== 'accepted' && active.current) {
      void refetch()
    }
  }
  const reason =
    !connected || isError
      ? unavailable
      : data === 'draft'
        ? t(
            'session.nativeChatToggleAction.draft',
            'Read only while there is a draft or someone is typing on the Mac.'
          )
        : data === 'blocked'
          ? t(
              'session.nativeChatToggleAction.blocked',
              'Read only. Check the terminal for a prompt or another device using input.'
            )
          : !ready
            ? unavailable
            : invalid
              ? t(
                  'session.nativeChatToggleAction.invalid',
                  'Use one line of plain text up to 2,000 characters. Commands are unavailable.'
                )
              : null
  return (
    <View style={styles.root}>
      {notice ? <Text style={styles.note}>{notice}</Text> : null}
      {reason ? <Text style={styles.note}>{reason}</Text> : null}
      {ready || draft ? (
        <MessageBox
          inline
          multiline={false}
          value={draft}
          onChangeText={(text) => updateDraft({ text })}
          editable={ready && !sending}
          placeholder={t('session.nativeChatToggleAction.reply', 'Message this session')}
          sendAccessibilityLabel={t('chat.composer.sendMessage', 'Send message')}
          canSend={canSend}
          sending={sending}
          onSend={() => void send()}
        />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { padding: spacing.md, gap: spacing.sm, backgroundColor: colors.chatCanvas },
  note: { ...type.chatMeta, color: colors.textSecondary }
}))
