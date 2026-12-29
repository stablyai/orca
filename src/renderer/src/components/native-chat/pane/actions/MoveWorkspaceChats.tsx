import { useState } from 'react'
import { Server } from 'lucide-react'
import { toast } from 'sonner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ChatMoveRequest, MoveWorkspace } from '#shared/rpc-contract/workspace-chat-migration'
import { HostCombobox, type HostComboboxOption } from '@/components/host-picker/HostCombobox'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'

function Choice({
  label,
  options,
  pick
}: {
  label: string
  options: HostComboboxOption[]
  pick: (id: string) => void
}) {
  const [value, setValue] = useState('')
  return (
    <HostCombobox
      value={value}
      placeholder={label}
      searchPlaceholder={label}
      ariaLabel={label}
      className="w-full"
      options={options}
      onChange={(id) => {
        setValue(id)
        pick(id)
      }}
    />
  )
}
function workspaceLabel(w: MoveWorkspace) {
  return `${w.label} · ${w.key.slice(0, 8)}`
}

export function useMoveWorkspaceChats() {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  async function choose(title: string, options: HostComboboxOption[], subtitle?: string) {
    const picked = { id: '' }
    if (!options.length) {
      toast.error(t('chatMove.none', 'No matching choices available.'))
      return
    }
    if (
      await confirm({
        title,
        subtitle,
        details: (
          <Choice
            label={title}
            options={options}
            pick={(id) => {
              picked.id = id
            }}
          />
        ),
        confirmLabel: t('chatMove.next', 'Next')
      })
    ) {
      if (!picked.id) {
        toast.error(t('chatMove.required', 'Select an option to continue.'))
      }
      return picked.id
    }
    return undefined
  }
  return async (hostId: ExecutionHostId, chatId?: string, workspaceId?: string) => {
    try {
      const host = { hostId }
      const servers = await callBotRpc(host, 'bots.migration.targets')
      const to = await choose(
        t('chatMove.server', 'Choose a paired server'),
        servers.map((server) => ({
          id: server.environmentId,
          label: server.name,
          detail: server.environmentId.slice(0, 8)
        }))
      )
      if (!to) {
        return
      }
      const plan = await callBotRpc(
        host,
        'chats.migration.plan',
        { to, workspaceId },
        { timeoutMs: 60000 }
      )
      const selected = chatId
        ? `chat:${chatId}`
        : await choose(t('chatMove.source', 'Choose chats to move'), [
            ...(plan.current
              ? [
                  {
                    id: `workspace:${plan.current}`,
                    label: t('chatMove.here', 'All chats in this workspace')
                  }
                ]
              : []),
            { id: 'all', label: t('chatMove.all', 'All workspace chats on this computer') },
            ...plan.workspaces
              .filter((w) => w.key !== plan.current)
              .map((w) => ({
                id: `workspace:${w.key}`,
                label: workspaceLabel(w),
                group: t('chatMove.workspaces', 'Workspaces')
              })),
            ...plan.chats.map((c) => ({
              id: `chat:${c.id}`,
              label: c.title || c.id,
              detail: `${c.workspace.slice(0, 8)} · ${c.id.slice(0, 8)}`,
              group: c.archived
                ? t('chatMove.archived', 'Archived chats')
                : t('chatMove.open', 'Open chats')
            }))
          ])
      if (!selected) {
        return
      }
      const rows = plan.chats.filter(
        (c) =>
          selected === 'all' ||
          selected === `chat:${c.id}` ||
          selected === `workspace:${c.workspace}`
      )
      if (!rows.length) {
        toast.error(t('chatMove.empty', 'No eligible chats in this selection.'))
        return
      }
      const keys = new Set(rows.map((c) => c.workspace))
      const mapping: { from: string; to: string }[] = []
      const labels: string[] = []
      for (const source of plan.workspaces.filter((w) => keys.has(w.key))) {
        const choices = plan.destinations.filter(
          (w) => w.kind === source.kind && !mapping.some((m) => m.to === w.key)
        )
        const destination = await choose(
          t('chatMove.destination', 'Choose destination workspace'),
          choices.map((w) => ({ id: w.key, label: workspaceLabel(w) })),
          workspaceLabel(source)
        )
        if (!destination) {
          return
        }
        mapping.push({ from: source.key, to: destination })
        labels.push(
          `${workspaceLabel(source)} → ${workspaceLabel(choices.find((w) => w.key === destination)!)}`
        )
      }
      const selection: ChatMoveRequest['selection'] =
        selected === 'all'
          ? { kind: 'all', mapping }
          : selected.startsWith('chat:')
            ? { kind: 'chat', id: rows[0].id, target: mapping[0].to }
            : { kind: 'workspace', id: mapping[0].from, target: mapping[0].to }
      if (
        !(await confirm({
          title: t('chatMove.review', 'Move {{total}} chat(s) to {{server}}?', {
            total: rows.length,
            server: servers.find((s) => s.environmentId === to)?.name
          }),
          description: t(
            'chatMove.note',
            'History and supported attachments move. Source chats become read-only. Code and running processes stay here.'
          ),
          details: (
            <div className="max-h-48 scrollbar-sleek overflow-auto whitespace-pre-wrap text-sm">
              {labels.join('\n')}
            </div>
          ),
          confirmLabel: t('bots.move.confirm', 'Move'),
          initialFocus: 'cancel'
        }))
      ) {
        return
      }
      const result = await callBotRpc(
        host,
        'chats.migrate',
        { to, selection, expectedIds: rows.map((c) => c.id) },
        { timeoutMs: 600000 }
      )
      const failed = result.filter((r) => r.error)
      if (failed.length) {
        toast.error(failed.map((r) => `${r.id} · ${r.error}`).join('\n'))
        return
      }
      toast.success(t('chatMove.done', 'Moved {{total}} chat(s).', { total: result.length }))
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t('chatMove.failed', 'Could not move chats.')
      )
    }
  }
}

export function MoveWorkspaceChats({
  hostId = 'local',
  chatId,
  workspaceId
}: {
  hostId?: ExecutionHostId
  chatId?: string
  workspaceId?: string
}) {
  const t = useTranslate()
  const move = useMoveWorkspaceChats()
  return (
    <DropdownMenuItem onSelect={() => void move(hostId, chatId, workspaceId)}>
      <Server className="size-3.5" />
      {chatId
        ? t('bots.move.menu', 'Move to Remote Server…')
        : t('chatMove.action', 'Move chats to server…')}
    </DropdownMenuItem>
  )
}
