import { useTeamCopy } from './team-copy'
import { pollVisible } from './poll-visible'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { useEffect, useRef, useState } from 'react'
import { Bot, MessagesSquare, Users } from 'lucide-react'
import type { Directory, Message, Room, Run } from '../../../../shared/team/contracts'
import { Button } from '@/components/ui/button'
import { Composer } from './TeamComposer'

type Props = { directory: Directory; room: Room; self: string; refresh: () => Promise<void> }
function useTimeline(roomId: string, refresh: Props['refresh']) {
  const [messages, setMessages] = useState<Message[]>([])
  const [runs, setRuns] = useState<Record<string, Run>>({})
  const [error, setError] = useState<'' | 'gap' | 'removed' | 'reconnect'>('')
  useEffect(() => {
    let alive = true
    let after = 0
    const dispose = pollVisible(async () => {
      try {
        const page = await window.api.team.call('events', { roomId, after })
        if (!alive) {
          return null
        }
        const added: Message[] = []
        const changes: Record<string, Run> = {}
        let memberChanged = false
        let cursor = after
        for (const item of page.events) {
          if (item.roomId !== roomId || item.seq !== cursor + 1) {
            setError('gap')
            return 2000
          }
          cursor = item.seq
          if (item.kind === 'message.created') {
            added.push(item.data)
          }
          if (item.kind === 'run.changed') {
            changes[item.data.runId] = item.data
          }
          if (item.kind === 'member.changed' && after > 0) {
            memberChanged = true
          }
        }
        if (added.length) {
          setMessages((old) => [...old, ...added])
        }
        if (Object.keys(changes).length) {
          setRuns((old) => ({ ...old, ...changes }))
        }
        if (memberChanged) {
          void refresh()
        }
        after = cursor
        setError('')
        return 0
      } catch (e) {
        if (!alive) {
          return null
        }
        if (String(e).includes('MEMBER_REMOVED')) {
          setMessages([])
          setRuns({})
          setError('removed')
          void refresh()
          return null
        }
        setError('reconnect')
        return 2000
      }
    })
    return () => {
      alive = false
      dispose()
    }
  }, [roomId, refresh])
  return { messages, runs, error }
}

export function TeamRoom({ directory, room, self, refresh }: Props) {
  const copy = useTeamCopy()
  const { messages, runs, error } = useTimeline(room.roomId, refresh)
  const [membersOpen, setMembersOpen] = useState(false)
  const [changing, setChanging] = useState(false)
  const [memberError, setMemberError] = useState('')
  const [root, setRoot] = useState<string>()
  const [reply, setReply] = useState<Message>()
  const timeline = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const agents = directory.agents.filter((a) => a.published)
  const people = [...directory.humans, ...agents]
  const names = new Map(people.map((p) => [p.actorId, p.displayName]))
  const display = (id: string) => names.get(id) ?? `${copy.former} · ${id.slice(0, 6)}`
  const byId = new Map(messages.map((m) => [m.messageId, m]))
  const grouped = new Map<string, Run[]>()
  for (const run of Object.values(runs)) {
    grouped.set(run.triggerId, [...(grouped.get(run.triggerId) ?? []), run])
  }
  const counts = new Map<string, number>()
  for (const m of messages) {
    if (m.threadRootId) {
      counts.set(m.threadRootId, (counts.get(m.threadRootId) ?? 0) + 1)
    }
  }
  const visible = messages.filter((m) => m.threadRootId === root || m.messageId === root)
  useEffect(() => {
    const node = timeline.current
    if (node && follow.current) {
      node.scrollTop = node.scrollHeight
    }
  }, [visible.length, root, runs])
  async function change(actorId: string, active: boolean) {
    setChanging(true)
    setMemberError('')
    try {
      await window.api.team.call('member', {
        key: createNonSecureContextUuid(),
        roomId: room.roomId,
        actorId,
        active
      })
      await refresh()
    } catch {
      setMemberError(copy.changeFailed)
    }
    setChanging(false)
  }
  function enter(id?: string) {
    follow.current = true
    setReply(undefined)
    setRoot(id)
  }
  return (
    <>
      <header className="flex items-center gap-2 border-b px-4 py-3">
        <h2 className="mr-auto truncate text-sm font-medium">{room.title}</h2>
        {root && (
          <Button size="xs" variant="outline" onClick={() => enter()}>
            {copy.back}
          </Button>
        )}
        {room.kind === 'group' && (
          <Button size="xs" variant="ghost" onClick={() => setMembersOpen((v) => !v)}>
            <Users />
            {copy.members(room.members.length)}
          </Button>
        )}
      </header>
      {membersOpen && (
        <section className="scrollbar-sleek max-h-44 overflow-auto border-b p-3">
          <p className="mb-2 text-xs text-muted-foreground">{copy.memberHistory}</p>
          {Array.from(new Set([...room.members, ...people.map((p) => p.actorId)])).map((id) => {
            const joined = room.members.includes(id)
            if (!joined && room.ownerId !== self) {
              return null
            }
            return (
              <div key={id} className="flex items-center justify-between gap-2 py-1 text-sm">
                <span className="truncate">
                  {display(id)} {id === room.ownerId ? copy.owner : ''}
                </span>
                {room.ownerId === self && id !== self && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={changing}
                    onClick={() => void change(id, !joined)}
                  >
                    {joined ? copy.remove : copy.add}
                  </Button>
                )}
              </div>
            )
          })}
          {memberError && (
            <p role="alert" className="text-xs text-destructive">
              {memberError}
            </p>
          )}
        </section>
      )}
      <div
        className="scrollbar-sleek min-h-0 flex-1 overflow-auto px-5 py-2"
        ref={timeline}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
      >
        {visible.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <MessagesSquare />
            {room.kind === 'group' ? copy.groupStart : copy.dmStart}
          </div>
        )}
        {visible.map((m) => {
          const quote = m.replyToId ? byId.get(m.replyToId) : undefined
          const turns = grouped.get(m.messageId) ?? []
          return (
            <article key={m.messageId} className="group border-b py-3 last:border-0">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {m.authorKind === 'agent' && <Bot className="size-4" />}
                <strong className="text-foreground">{m.authorName}</strong>
                <time dateTime={m.createdAt}>
                  {new Date(m.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </time>
                <div className="ml-auto flex">
                  <Button size="xs" variant="ghost" onClick={() => setReply(m)}>
                    {copy.reply}
                  </Button>
                  {!root && (
                    <Button size="xs" variant="ghost" onClick={() => enter(m.messageId)}>
                      {copy.thread} {counts.get(m.messageId) ?? ''}
                    </Button>
                  )}
                </div>
              </div>
              {quote && (
                <p className="my-1 truncate border-l-2 pl-2 text-xs text-muted-foreground">
                  {quote.authorName} · {quote.text}
                </p>
              )}
              <p className="mt-1.5 text-sm leading-relaxed whitespace-pre-wrap break-words">
                {room.kind === 'group' &&
                  m.mentionIds.map((id) => (
                    <span className="mr-1.5 rounded bg-muted px-1 text-xs" key={id}>
                      @{display(id)}
                    </span>
                  ))}
                {m.text}
              </p>
              {turns.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {turns.map((run) => (
                    <span
                      key={run.runId}
                      className="rounded-md border px-2 py-1 text-xs text-muted-foreground"
                    >
                      {display(run.agentId)} · {copy[run.status]}
                      {run.reason ? ` · ${run.reason}` : ''}
                      {run.status === 'needs_review' && (
                        <code className="ml-1 select-text">{run.runId}</code>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </article>
          )
        })}
      </div>
      {error && (
        <p role="alert" className="px-4 text-xs text-destructive">
          {copy[error]}
        </p>
      )}
      <Composer
        key={root ?? 'main'}
        room={room}
        directory={directory}
        self={self}
        reply={reply}
        root={root}
        cancelReply={() => setReply(undefined)}
        sent={() => {
          follow.current = true
          setReply(undefined)
        }}
      />
    </>
  )
}
