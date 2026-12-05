import React, { useEffect, useRef } from 'react'
import { Building2, Plus, Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/index'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import type { Office, OfficePost } from '../../../../shared/offices/office-record'
import { OfficeComposer } from './OfficeComposer'
import { OfficeSessionCard } from './OfficeSessionCard'
import { OfficePanel } from './OfficePanel'

/** An office: its chat in the middle, its members and where it runs on the right. */
export default function OfficePage(): React.JSX.Element {
  const t = useTranslate()
  const office = useAppStore((s) =>
    s.offices.find((candidate) => candidate.id === s.activeOfficeId)
  )
  const setOfficeDialog = useAppStore((s) => s.setOfficeDialog)
  if (!office) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-chat-canvas text-center">
        <Building2 className="size-6 text-muted-foreground" aria-hidden />
        <p className="max-w-sm text-sm text-muted-foreground">
          {t(
            'office.page.empty',
            'An office lets you send work to several agents from one chat. Their sessions run in the workspace you pick.'
          )}
        </p>
        <Button type="button" size="sm" onClick={() => setOfficeDialog({ officeId: null })}>
          <Plus />
          {t('office.section.new', 'New office')}
        </Button>
      </div>
    )
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-chat-canvas">
        <OfficeHeader office={office} />
        <OfficeTimeline office={office} />
        <OfficeComposer key={office.id} office={office} />
      </div>
      <OfficePanel office={office} />
    </div>
  )
}

function OfficeHeader({ office }: { office: Office }): React.JSX.Element {
  const t = useTranslate()
  const setOfficeDialog = useAppStore((s) => s.setOfficeDialog)
  const settingsLabel = t('office.row.settings', 'Office Settings…')
  return (
    <div className="flex h-(--workspace-tab-row-height) shrink-0 items-center gap-2 border-b border-border bg-tab-bar px-3">
      <Building2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate text-[13px] font-medium text-tab-active-foreground">
        {office.name}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="ml-auto"
        aria-label={settingsLabel}
        title={settingsLabel}
        onClick={() => setOfficeDialog({ officeId: office.id })}
      >
        <Settings2 className="size-3.5" />
      </Button>
    </div>
  )
}

function OfficeTimeline({ office }: { office: Office }): React.JSX.Element {
  const t = useTranslate()
  const endRef = useRef<HTMLDivElement>(null)
  const last = office.posts.at(-1)
  // The newest post, and each session it starts, scrolls into view like a chat's latest turn.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [last?.id, last?.sessions.length])
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-3 px-4 py-5">
        {office.posts.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {office.bot.mode === 'off'
              ? t(
                  'office.chat.emptyMembers',
                  'Send a message and each agent that is on starts a session on it. Their progress and replies show up here.'
                )
              : t(
                  'office.chat.emptyBot',
                  'Send a message and the Orca Bot plans it with you or hands the parts to the office’s agents. Its progress shows up here.'
                )}
          </p>
        ) : (
          office.posts.map((post) => <OfficePostBlock key={post.id} post={post} />)
        )}
        <div ref={endRef} />
      </div>
    </div>
  )
}

/** A post stays "sending" briefly while its sessions are admitted; after that it just shows none. */
const SENDING_WINDOW_MS = 60_000

function OfficePostBlock({ post }: { post: OfficePost }): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(15_000)
  const sending = post.sessions.length === 0 && now - post.at < SENDING_WINDOW_MS
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl border border-chat-user-border bg-chat-user-surface px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap text-chat-foreground-strong">
          {post.text}
        </div>
      </div>
      {post.sessions.map((session) => (
        <OfficeSessionCard key={session.sessionId} session={session} />
      ))}
      {sending ? (
        <p className="text-xs text-muted-foreground">
          {t('office.chat.sending', 'Starting sessions…')}
        </p>
      ) : null}
    </div>
  )
}
