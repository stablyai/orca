import { useTeamCopy } from './team-copy'
import { pollVisible } from './poll-visible'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Hash, MessagesSquare, Plus, UsersRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { Agent, ClientConfig, Directory, Room } from '../../../../shared/team/contracts'
import { TeamRoom } from './TeamRoom'

type PanelProps = { config: ClientConfig; onClose: () => void }
const blank: Directory = { agents: [], humans: [], maintainer: false }
export default function TeamPanel({ config, onClose }: PanelProps) {
  const copy = useTeamCopy()
  const [directory, setDirectory] = useState(blank)
  const [rooms, setRooms] = useState<Room[]>([])
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState(false)
  const version = useRef(0)
  const self = config.memberId
  const room = rooms.find((r) => r.roomId === selected)
  const refresh = useCallback(async () => {
    const revision = ++version.current
    try {
      const [data, index] = await Promise.all([
        window.api.team.call('directory', null),
        window.api.team.call('rooms', null)
      ])
      if (revision !== version.current) {
        return
      }
      setDirectory(data)
      setRooms(index.rooms)
      setOffline(false)
    } catch {
      if (revision === version.current) {
        setOffline(true)
      }
    }
  }, [])
  useEffect(() => {
    return pollVisible(async () => {
      await refresh()
      return 5000
    })
  }, [refresh])
  async function perform(action: () => Promise<Room | void>) {
    if (busy) {
      return
    }
    setBusy(true)
    setNotice('')
    try {
      const opened = await action()
      await refresh()
      if (opened) {
        setSelected(opened.roomId)
      }
    } catch {
      setNotice(copy.notConfirmed)
    }
    setBusy(false)
  }
  async function publish(agent: Agent) {
    await window.api.team.call('publish', {
      key: createNonSecureContextUuid(),
      agentId: agent.actorId,
      expectedRevision: agent.revision,
      published: !agent.published
    })
  }
  return (
    <Dialog
      open
      onOpenChange={(visible) => {
        if (!visible) {
          onClose()
        }
      }}
    >
      <DialogContent
        size="flush"
        className="flex h-[min(78vh,740px)] flex-col overflow-hidden sm:max-w-5xl"
      >
        <header className="flex items-center gap-3 border-b px-5 py-3 pr-12">
          <UsersRound className="size-4" />
          <DialogTitle>{copy.open}</DialogTitle>
          <DialogDescription className="ml-auto min-w-0">
            {directory.humans.find((u) => u.actorId === self)?.displayName} · {config.url}
          </DialogDescription>
        </header>
        {(offline || notice) && (
          <div role="alert" className="px-5 pt-3 text-xs text-destructive">
            {offline ? copy.offline : notice}
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          <aside className="scrollbar-sleek flex w-1/4 min-w-36 flex-col gap-1 overflow-auto border-r bg-muted/30 p-2">
            <Button
              variant="ghost"
              className="justify-start"
              size="sm"
              onClick={() => setSelected('')}
            >
              <Bot />
              {copy.agents}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setSelected('new')}>
              <Plus />
              {copy.newGroup}
            </Button>
            <div className="mt-3 px-2 text-xs font-medium text-muted-foreground">
              {copy.conversations}
            </div>
            {rooms.map((item) => {
              const active = selected === item.roomId
              return (
                <Button
                  key={item.roomId}
                  variant={active ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-current={active ? 'page' : undefined}
                  className="justify-start"
                  onClick={() => setSelected(item.roomId)}
                >
                  {item.kind === 'group' ? <Hash /> : <MessagesSquare />}
                  <span className="truncate">{item.title}</span>
                </Button>
              )
            })}
          </aside>
          <main className="flex min-w-0 flex-1 flex-col">
            {room ? (
              <TeamRoom
                key={room.roomId}
                room={room}
                self={self}
                directory={directory}
                refresh={refresh}
              />
            ) : selected === 'new' ? (
              <NewRoom
                directory={directory}
                self={self}
                busy={busy}
                create={(input) => void perform(() => window.api.team.call('create', input))}
              />
            ) : (
              <section className="scrollbar-sleek overflow-auto p-5">
                <h2 className="font-medium">{copy.agents}</h2>
                <p className="mt-1 mb-4 text-xs text-muted-foreground">{copy.intro}</p>
                {directory.agents.length === 0 && <p className="text-sm">{copy.empty}</p>}
                {directory.agents.map((agent) => (
                  <div
                    key={agent.actorId}
                    className="flex flex-wrap items-center gap-3 border-b py-4"
                  >
                    <Bot className="size-4" />
                    <div className="mr-auto min-w-0">
                      <p className="truncate text-sm font-medium">{agent.displayName}</p>
                      <p className="text-xs text-muted-foreground">
                        {agent.published ? copy.shared : copy.privateBot} ·{' '}
                        {agent.online ? copy.online : copy.queued} ·{' '}
                        {agent.provider && `${agent.provider} · `}
                        {agent.actorId.slice(0, 6)}
                      </p>
                    </div>
                    {directory.maintainer && (
                      <PublishButton
                        key={agent.revision}
                        agent={agent}
                        disabled={busy}
                        toggle={() => void perform(() => publish(agent))}
                      />
                    )}
                    {agent.published && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void perform(() =>
                            window.api.team.call('create', {
                              kind: 'direct',
                              members: [agent.actorId],
                              key: createNonSecureContextUuid()
                            })
                          )
                        }
                      >
                        {copy.direct}
                      </Button>
                    )}
                  </div>
                ))}
              </section>
            )}
          </main>
        </div>
      </DialogContent>
    </Dialog>
  )
}
function PublishButton({
  agent,
  disabled,
  toggle
}: {
  agent: Agent
  disabled: boolean
  toggle: () => void
}) {
  const copy = useTeamCopy()
  const [confirm, setConfirm] = useState(false)
  if (confirm) {
    return (
      <div className="max-w-60 text-xs">
        <p className="mb-2 text-muted-foreground">
          {agent.published ? copy.withdrawWarning : copy.shareWarning}
        </p>
        <Button size="xs" variant="ghost" onClick={() => setConfirm(false)}>
          {copy.cancel}
        </Button>
        <Button disabled={disabled} size="xs" onClick={toggle}>
          {agent.published ? copy.confirmWithdrawal : copy.confirmShare}
        </Button>
      </div>
    )
  }
  return (
    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setConfirm(true)}>
      {agent.published ? copy.withdraw : copy.share}
    </Button>
  )
}
type Create = { kind: 'group'; members: string[]; key: string; title: string }
function NewRoom({
  directory,
  self,
  busy,
  create
}: {
  directory: Directory
  self: string
  busy: boolean
  create: (input: Create) => void
}) {
  const copy = useTeamCopy()
  const [title, setTitle] = useState('')
  const [members, setMembers] = useState<string[]>([])
  const [key, setKey] = useState(() => createNonSecureContextUuid())
  return (
    <form
      className="scrollbar-sleek flex flex-col gap-4 overflow-auto p-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (title.trim() && !busy) {
          create({ title: title.trim(), members, key, kind: 'group' })
        }
      }}
    >
      <h2 className="font-medium">{copy.newGroup}</h2>
      <Input
        aria-label={copy.groupName}
        placeholder={copy.groupHint}
        maxLength={120}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value)
          setKey(createNonSecureContextUuid())
        }}
      />
      <p className="text-xs text-muted-foreground">{copy.history}</p>
      {[copy.people, 'Agent'].map((name, index) => (
        <fieldset key={name} className="space-y-2">
          <legend className="text-xs font-medium text-muted-foreground">{name}</legend>
          {(index ? directory.agents.filter((a) => a.published) : directory.humans)
            .filter((a) => a.actorId !== self)
            .map((a) => (
              <label key={a.actorId} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={members.includes(a.actorId)}
                  onCheckedChange={(checked) => {
                    setKey(createNonSecureContextUuid())
                    setMembers((old) =>
                      checked ? [...old, a.actorId] : old.filter((id) => id !== a.actorId)
                    )
                  }}
                />
                {a.displayName}
                <span className="text-xs text-muted-foreground">{a.actorId.slice(0, 6)}</span>
              </label>
            ))}
        </fieldset>
      ))}
      <Button className="self-start" disabled={!title.trim() || busy} type="submit">
        {copy.create}
      </Button>
    </form>
  )
}
