import { useState, type RefObject } from 'react'
import { Check } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import { useNativeChatWorkspaceTranscripts } from './use-native-chat-workspace-transcripts'
import { buildNativeChatTranscriptAttachment } from './native-chat-transcript-attachment'

const SHOWN_FIRST = 4
const SHOWN_MOST = 24

type NativeChatTranscriptAttachmentsProps = {
  worktreeId: string
  composerRef: RefObject<NativeChatComposerHandle | null>
}

/** Under an empty chat's welcome: this workspace's earlier chats, each attached as a transcript file
 *  to the first message when clicked. Off unless the setting is on. */
export function NativeChatTranscriptAttachments(
  props: NativeChatTranscriptAttachmentsProps
): React.JSX.Element | null {
  const enabled = useAppStore((state) => state.settings?.nativeChatTranscriptAttachments === true)
  // Mounted only when on, so a chat with the setting off never scans Session History.
  return enabled ? <TranscriptChips {...props} /> : null
}

function TranscriptChips({
  worktreeId,
  composerRef
}: NativeChatTranscriptAttachmentsProps): React.JSX.Element | null {
  const t = useTranslate()
  const sessions = useNativeChatWorkspaceTranscripts(worktreeId)
  const attach = async (session: AiVaultSession): Promise<boolean> => {
    const text = await buildNativeChatTranscriptAttachment(session)
    const attached =
      text !== null && (composerRef.current?.attachText?.(text, chipTitle(session)) ?? false)
    if (!attached) {
      toast.error(
        t(
          'components.native-chat.transcriptAttachments.failed',
          "Couldn't attach that chat's transcript. Try again once the message box is ready."
        )
      )
    }
    return attached
  }
  return <NativeChatTranscriptChipList sessions={sessions} attach={attach} />
}

/** The chips themselves: the newest few, the rest behind "+N more"; each one checks off once attached. */
export function NativeChatTranscriptChipList({
  sessions,
  attach
}: {
  sessions: readonly AiVaultSession[]
  attach: (session: AiVaultSession) => Promise<boolean>
}): React.JSX.Element | null {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const [states, setStates] = useState<Record<string, 'adding' | 'added'>>({})
  if (sessions.length === 0) {
    return null
  }
  const shown = sessions.slice(0, expanded ? SHOWN_MOST : SHOWN_FIRST)
  const hidden = Math.min(sessions.length, SHOWN_MOST) - shown.length
  const pick = async (session: AiVaultSession): Promise<void> => {
    setStates((previous) => ({ ...previous, [session.id]: 'adding' }))
    const attached = await attach(session)
    setStates((previous) => {
      const next = { ...previous }
      if (attached) {
        next[session.id] = 'added'
      } else {
        delete next[session.id]
      }
      return next
    })
  }

  return (
    <div
      className="flex w-full max-w-xl flex-col items-center gap-2 pt-2"
      data-native-chat-transcript-attachments
    >
      <p className="text-xs text-chat-foreground-faint">
        {t('components.native-chat.transcriptAttachments.label', 'Add chat transcripts')}
      </p>
      <div className="flex flex-wrap justify-center gap-1.5">
        {shown.map((session) => {
          const state = states[session.id]
          const title = chipTitle(session)
          return (
            <Button
              key={session.id}
              type="button"
              variant="secondary-pill"
              size="pill"
              className="max-w-56"
              disabled={state !== undefined}
              title={title}
              aria-label={t(
                'components.native-chat.transcriptAttachments.chipLabel',
                'Attach transcript of {{title}}',
                { title }
              )}
              onClick={() => void pick(session)}
            >
              {state === 'adding' ? (
                <LoadingSpinner className="size-3" />
              ) : state === 'added' ? (
                <Check />
              ) : (
                <AgentIcon agent={session.agent} size={12} />
              )}
              <span className="truncate">{title}</span>
            </Button>
          )
        })}
        {hidden > 0 ? (
          <Button type="button" variant="ghost-muted" size="pill" onClick={() => setExpanded(true)}>
            {t('components.native-chat.transcriptAttachments.more', '+{{count}} more', {
              count: hidden
            })}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function chipTitle(session: AiVaultSession): string {
  return session.title.trim() || session.sessionId
}
