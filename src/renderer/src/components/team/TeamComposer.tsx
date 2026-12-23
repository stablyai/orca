import { useTeamCopy } from './team-copy'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { useRef, useState } from 'react'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { Directory, Message, Room, Post } from '../../../../shared/team/contracts'

type Props = {
  room: Room
  directory: Directory
  self: string
  reply?: Message
  root?: string
  cancelReply: () => void
  sent: () => void
}

export function Composer({ room, directory, self, root, reply, cancelReply, sent }: Props) {
  const copy = useTeamCopy()
  const [text, setText] = useState('')
  const [ids, setIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const pending = useRef<Post | null>(null)
  const agents = directory.agents.filter((a) => a.published && room.members.includes(a.actorId))
  const targets = [
    ...agents,
    ...directory.humans.filter((h) => h.actorId !== self && room.members.includes(h.actorId))
  ]
  const stale = ids.filter((id) => !targets.some((t) => t.actorId === id))
  const direct = room.kind === 'direct'
  const unavailable = direct && agents.length === 0
  async function submit() {
    if (!text.trim() || busy || unavailable || stale.length) {
      return
    }
    const body = {
      text: text.trim(),
      mentionIds: ids,
      threadRootId: root,
      replyToId: reply?.messageId
    }
    const post = {
      ...body,
      clientMessageId: pending.current?.clientMessageId ?? createNonSecureContextUuid()
    }
    if (pending.current && JSON.stringify(post) !== JSON.stringify(pending.current)) {
      post.clientMessageId = createNonSecureContextUuid()
    }
    pending.current = post
    setBusy(true)
    setFailure('')
    try {
      await window.api.team.call('send', { roomId: room.roomId, post })
      pending.current = null
      setIds([])
      setText('')
      sent()
    } catch {
      setFailure(copy.sendFailed)
    }
    setBusy(false)
  }
  return (
    <div className="border-t p-3">
      {reply && (
        <div className="mb-2 flex items-center gap-2 text-xs">
          <span className="flex-1 truncate text-muted-foreground">
            {copy.reply} {reply.authorName} · {reply.text}
          </span>
          <Button variant="ghost" size="xs" onClick={cancelReply}>
            {copy.cancel}
          </Button>
        </div>
      )}
      {!direct && (
        <div className="scrollbar-sleek mb-2 flex max-h-20 flex-wrap items-center gap-1 overflow-auto">
          {targets.map((t) => {
            const on = ids.includes(t.actorId)
            const agent = agents.find((a) => a.actorId === t.actorId)
            return (
              <Button
                size="xs"
                key={t.actorId}
                aria-pressed={on}
                disabled={busy}
                variant={on ? 'secondary' : 'outline'}
                onClick={() =>
                  setIds((old) => (on ? old.filter((i) => i !== t.actorId) : [...old, t.actorId]))
                }
              >
                {on ? '✓ ' : ''}@{t.displayName}
                {targets.some(
                  (other) => other.actorId !== t.actorId && other.displayName === t.displayName
                )
                  ? ` · ${t.actorId.slice(0, 6)}`
                  : ''}
                {agent ? (agent.online ? copy.botTag : copy.offlineTag) : ''}
              </Button>
            )
          })}
          {stale.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setIds((old) => old.filter((id) => !stale.includes(id)))}
            >
              {copy.clear}
            </Button>
          )}
        </div>
      )}
      <Textarea
        value={text}
        disabled={busy || unavailable}
        aria-label={copy.composerName}
        maxLength={16000}
        rows={2}
        placeholder={unavailable ? copy.unavailable : direct ? copy.ask : copy.hint}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      <div className="mt-2 flex items-center gap-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {failure ||
            (direct
              ? copy.direct
              : copy.trigger(ids.filter((id) => agents.some((a) => a.actorId === id)).length))}
        </span>
        <Button
          size="sm"
          disabled={busy || !text.trim() || unavailable || stale.length > 0}
          onClick={() => void submit()}
        >
          <Send />
          {busy ? copy.sending : copy.send}
        </Button>
      </div>
    </div>
  )
}
