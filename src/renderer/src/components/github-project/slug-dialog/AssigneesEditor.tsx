import { PassiveAvatar } from '@/components/ui/passive-avatar'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useMemo, useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useRepoAssigneesBySlug } from '@/lib/work-items/github/useGitHubSlugMetadata'
import { useTranslate } from '@/i18n/use-translate'

export function AssigneesEditor({
  owner,
  repo,
  host,
  selected,
  disabled,
  sourceTarget,
  onChange
}: {
  owner: string
  repo: string
  host?: string
  selected: string[]
  disabled?: boolean
  sourceTarget: RuntimeClientTarget
  onChange: (add: string[], remove: string[]) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  // Key by sorted assignee values so fresh parent arrays cannot trigger redundant IPC while the popover is open.
  const seedKey = useMemo(() => selected.slice().sort().join(','), [selected])
  const metadata = useRepoAssigneesBySlug(
    open ? owner : null,
    open ? repo : null,
    seedKey ? seedKey.split(',') : [],
    sourceTarget,
    host
  )
  return (
    <Popover open={open} onOpenChange={(o) => !disabled && setOpen(o)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="rounded-md border border-border/50 bg-muted/30 px-2 py-0.5 text-[11px] hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-muted/30"
        >
          {t('auto.components.github.project.slug.dialog.AssigneesEditor.98914e6b36', 'Assignees:')}
          {selected.length === 0
            ? t('auto.components.github.project.slug.dialog.AssigneesEditor.94a4e6e4fa', 'none')
            : selected.join(', ')}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64" wheelScroll>
        <div className="popover-scroll-content scrollbar-sleek p-1">
          {metadata.loading ? (
            <div className="px-2 py-1 text-xs text-muted-foreground">
              {t(
                'auto.components.github.project.slug.dialog.AssigneesEditor.529fec247b',
                'Loading…'
              )}
            </div>
          ) : (
            metadata.data.map((u) => {
              const isOn = selected.includes(u.login)
              return (
                <button
                  key={u.login}
                  type="button"
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted/50"
                  onClick={() => {
                    if (isOn) {
                      void onChange([], [u.login])
                    } else {
                      void onChange([u.login], [])
                    }
                  }}
                >
                  <span
                    className={cn(
                      'inline-block size-2 rounded-full',
                      isOn ? 'bg-primary' : 'bg-muted-foreground/40'
                    )}
                  />
                  {u.avatarUrl ? (
                    <PassiveAvatar name={u.login} src={u.avatarUrl} alt="" className="size-4" />
                  ) : null}
                  {u.login}
                </button>
              )
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
