import { useRef, useState, type RefObject } from 'react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useBotGroups } from '@/lib/bot-group-list'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { localGroupWorkspaceSource as source } from './bot-group-workspace-source'
import {
  confirmed,
  distinctLabel,
  distinguish,
  same,
  type Target
} from './bot-group-workspace-options'
import type { BotGroup } from '../../../../shared/bots/bot-group'

type Entry = {
  group: BotGroup
  target: Target
  revision: number
  from: string
  to: string
  linked: boolean
}

async function applyWorkspaceMenuChoice(args: {
  row: Entry
  lock: RefObject<boolean>
  setBusy: (v: boolean) => void
  setWarning: (v: boolean) => void
  reload: () => Promise<void>
}) {
  if (args.lock.current) {
    return
  }
  args.lock.current = true
  args.setBusy(true)
  try {
    const { group, target, linked, revision } = args.row
    const latest = await source.read(group)
    const valid =
      latest.revision === revision &&
      !latest.pendingStop &&
      distinguish(latest.folders).some(
        (r) => same(r.folder, target) && !r.ambiguous && !r.folder.unavailable
      ) &&
      (!linked || same(latest.target, target))
    if (!valid) {
      await args.reload()
      args.setWarning(true)
      return
    }
    if (!linked) {
      const saved = await source.save(group, target, revision)
      if (!confirmed(await source.read(group), target, revision, saved)) {
        await args.reload()
        args.setWarning(true)
        return
      }
    }
    await openBotGroup(group)
    await args.reload()
  } catch {
    await args.reload()
    args.setWarning(true)
  } finally {
    args.lock.current = false
    args.setBusy(false)
  }
}

export function WorkspaceGroupsMenu({ id }: { id: string }) {
  const groups = useBotGroups()
  const t = useTranslate()
  const [rows, setRows] = useState<Entry[]>()
  const [review, setReview] = useState<Entry>()
  const [query, setQuery] = useState('')
  const [warning, setWarning] = useState(false)
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  const lock = useRef(false)
  async function load() {
    const ticket = ++request.current
    setReview(undefined)
    setRows(undefined)
    setWarning(false)
    const allowed: Entry[] = []
    for (const group of groups) {
      if (group.hostId !== 'local' || ticket !== request.current) {
        continue
      }
      try {
        const { folders, revision, target } = await source.read(group)
        const list = distinguish(folders)
        const choice = list.find((r) => r.folder.id === id && !r.ambiguous && !r.folder.unavailable)
        if (!choice) {
          continue
        }
        const here = { id, hostId: choice.folder.hostId }
        const currentMatch = target ? list.find((f) => same(f.folder, target)) : undefined
        const fromLabel = currentMatch
          ? (distinctLabel(currentMatch) ?? currentMatch.displayName)
          : target
            ? t('bots.groups.workspace.previousUnavailable', 'Previous workspace (unavailable)')
            : t('bots.groups.workspace.none', 'Not linked')
        allowed.push({
          group,
          target: here,
          revision,
          linked: same(here, target),
          to: distinctLabel(choice) ?? choice.displayName,
          from: fromLabel
        })
      } catch {
        if (ticket === request.current) {
          setWarning(true)
        }
      }
    }
    if (ticket === request.current) {
      setRows(
        allowed.sort(
          (a, b) =>
            Number(b.linked) - Number(a.linked) ||
            botGroupRoomLabel(a.group, undefined).localeCompare(
              botGroupRoomLabel(b.group, undefined)
            )
        )
      )
    }
  }
  const choose = (row: Entry) =>
    applyWorkspaceMenuChoice({ row, lock, setBusy, setWarning, reload: load })

  return (
    <DropdownMenuSub
      onOpenChange={(open) => {
        if (open) {
          void load()
        } else {
          ++request.current
        }
      }}
    >
      <DropdownMenuSubTrigger>
        {t('bots.groups.workspace.related', 'Linked groups')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-w-72">
        <div className="max-h-80 overflow-auto scrollbar-sleek">
          <input
            aria-label={t('bots.groups.workspace.searchGroups', 'Search groups')}
            placeholder={t('bots.groups.workspace.searchGroups', 'Search groups')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') {
                e.stopPropagation()
              }
            }}
          />
          <p className="whitespace-normal px-2 text-xs">
            {t(
              'bots.groups.workspace.future',
              'Only new requests change. Queued and running tasks and their follow-ups keep their original workspace.'
            )}
          </p>
          {warning && (
            <p role="alert">
              {t(
                'bots.groups.workspace.check',
                'Could not verify all links. Check before changing.'
              )}
            </p>
          )}
          {review && (
            <div className="whitespace-normal p-2">
              <p>
                {review.group.name} · {review.from} → {review.to}
              </p>
              <button disabled={busy} onClick={() => void choose(review)}>
                {t('bots.groups.workspace.apply', 'Confirm change')}
              </button>
              <button disabled={busy} onClick={() => setReview(undefined)}>
                {t('bots.groups.workspace.cancel', 'Cancel')}
              </button>
            </div>
          )}
          {rows &&
            !rows.some((r) =>
              botGroupRoomLabel(r.group, undefined)
                .toLowerCase()
                .includes(query.trim().toLowerCase())
            ) && <p>{t('bots.groups.workspace.noGroups', 'No matching groups')}</p>}
          {!rows ? (
            <p>{t('bots.groups.workspace.loading', 'Loading workspaces…')}</p>
          ) : (
            rows
              .filter((r) =>
                botGroupRoomLabel(r.group, undefined)
                  .toLocaleLowerCase()
                  .includes(query.trim().toLocaleLowerCase())
              )
              .map((row) => (
                <DropdownMenuItem
                  key={row.group.id}
                  disabled={busy}
                  onSelect={(e) => {
                    e.preventDefault()
                    if (row.linked) {
                      void choose(row)
                    } else {
                      setReview(row)
                    }
                  }}
                >
                  {row.linked ? '✓ ' : `${t('bots.groups.workspace.link', 'Link group')} · `}
                  {botGroupRoomLabel(row.group, undefined)}
                </DropdownMenuItem>
              ))
          )}
        </div>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
