import type { ReactNode } from 'react'
import { LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCopyHolder } from '../../../../shared/perforce/workspace-copy/workspace-copy-types'
import {
  countedProgramNames,
  groupCopyHolders,
  heldFolderInCopy
} from './perforce-copy-holder-groups'

/** A warning that blocks the delete until the user ticks its box; without a label there is no box to tick. */
export function OptInWarning({
  id,
  checked,
  onChange,
  label,
  children
}: {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  label: string | null
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-destructive/40 p-3">
      <div className="flex gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {label === null ? null : (
        <div className="flex items-center gap-2 pl-6">
          <Checkbox
            id={id}
            checked={checked}
            onCheckedChange={(value) => onChange(value === true)}
          />
          <Label htmlFor={id}>{label}</Label>
        </div>
      )}
    </div>
  )
}

export function FileSample({ files, total }: { files: string[]; total: number }) {
  const t = useTranslate()
  return (
    <ul className="mt-1 list-disc pl-5 font-mono text-xs text-muted-foreground">
      {files.map((file) => (
        <li key={file} className="truncate">
          {file}
        </li>
      ))}
      {total > files.length ? (
        <li>
          {t('perforce.copies.andMore', 'and {{more}} more', {
            more: total - files.length
          })}
        </li>
      ) : null}
    </ul>
  )
}

function heldFolderText(holder: WorkspaceCopyHolder, copyRoot: string): string | null {
  const folder = heldFolderInCopy(holder, copyRoot)
  if (folder === null) {
    return null
  }
  return folder === ''
    ? translate('perforce.copies.holderHasRoot', 'Has the copy’s folder open')
    : translate('perforce.copies.holderHasFolder', 'Has {{folder}} open', { folder })
}

function closeYourselfText(holder: WorkspaceCopyHolder): string | null {
  if (holder.canEnd !== false) {
    return null
  }
  return holder.name.toLowerCase() === 'explorer.exe'
    ? translate(
        'perforce.copies.holderExplorer',
        'Close the Explorer window showing this folder; Orca does not end Explorer.'
      )
    : translate(
        'perforce.copies.holderCannotEnd',
        'Orca cannot end this program; close it yourself.'
      )
}

/**
 * Programs with the copy open: the user closes them and checks again, or opts in to ending them.
 * Like the checked-out files, the delete waits for one or the other.
 */
export function HoldersWarning({
  holders,
  copyRoot,
  checked,
  onChange,
  onCheckAgain,
  checking
}: {
  holders: WorkspaceCopyHolder[]
  copyRoot: string
  checked: boolean
  onChange: (checked: boolean) => void
  onCheckAgain: () => void
  checking: boolean
}) {
  const t = useTranslate()
  const endable = holders.some((holder) => holder.canEnd !== false)
  return (
    <OptInWarning
      id="perforce-copy-holders"
      checked={checked}
      onChange={onChange}
      label={
        endable
          ? t(
              'perforce.copies.endHoldersOptIn',
              'End these programs (anything unsaved in them is lost)'
            )
          : null
      }
    >
      {t(
        'perforce.copies.holdersWarning',
        'These programs have this copy open. Close them yourself and check again, or end them here.'
      )}
      <ul className="mt-2 flex flex-col gap-2">
        {groupCopyHolders(holders).map(({ holder, started }) => {
          const held = heldFolderText(holder, copyRoot)
          const closeYourself = closeYourselfText(holder)
          return (
            <li key={holder.pid} className="min-w-0">
              <div className="font-medium">
                {t('perforce.copies.programPid', '{{name}} (pid {{pid}})', {
                  name: holder.name,
                  pid: holder.pid
                })}
              </div>
              {held ? <div className="text-xs text-muted-foreground">{held}</div> : null}
              <div className="line-clamp-2 break-all font-mono text-xs text-muted-foreground">
                {holder.commandLine}
              </div>
              {started.length > 0 ? (
                <div className="text-xs text-muted-foreground">
                  {t('perforce.copies.holderStarted', 'Started from it: {{programs}}', {
                    programs: countedProgramNames(started)
                  })}
                </div>
              ) : null}
              {closeYourself ? (
                <div className="text-xs text-destructive">{closeYourself}</div>
              ) : null}
              {/* Why: a child Orca cannot end keeps the delete disabled even when its shell can be ended. */}
              {started.map((child) => {
                const childCloseYourself = closeYourselfText(child)
                return childCloseYourself ? (
                  <div key={child.pid} className="text-xs text-destructive">
                    {t('perforce.copies.programPid', '{{name}} (pid {{pid}})', {
                      name: child.name,
                      pid: child.pid
                    })}
                    : {childCloseYourself}
                  </div>
                ) : null
              })}
            </li>
          )
        })}
      </ul>
      <div className="mt-2">
        <Button variant="outline" size="xs" onClick={onCheckAgain} disabled={checking}>
          {checking ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
          {t('perforce.copies.checkAgain', 'Check again')}
        </Button>
      </div>
    </OptInWarning>
  )
}

export function SummaryList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <div className="mb-1 font-medium">{title}</div>
      <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
        {items.map((item) => (
          <li key={item} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}
