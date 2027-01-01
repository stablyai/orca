import React from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapse } from '@/components/ui/collapse'
import { DialogFooter } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type {
  WslMovePreview,
  WslMoveRefusal,
  WslMoveRowRef
} from '#shared/wsl-move/wsl-move-driver-types'
import {
  wslMoveBrowserLoginsNotCarried,
  wslMoveChatsStayCopy,
  wslMoveRefusalMessage,
  wslMoveRelayedPhonesCopy
} from './wsl-move-copy'
import { wslMoveRefusalRepairable, wslMoveScopeRefusalReason } from './wsl-move-scope-refusal-copy'
import { WslMoveNotMovingList, type WslMoveNotMovingLine } from './WslMoveNotMovingList'
import type { WslMoveCounts, WslMoveProjectRow } from '../start-move/wsl-move-scope-rows'
import { useWslBridgeWayBack } from '../distro-offline/use-wsl-bridge-way-back'
import { WslMoveBlockerList, type WslMoveBlockerView } from './WslMoveBlockerList'

type WslMovePreviewBodyProps = {
  distro: string
  rows: WslMoveProjectRow[]
  selected: readonly WslMoveRowRef[]
  /** One move can't carry all the listed projects; the first ones that fit start checked. */
  tooMuchForOneMove?: boolean
  /** From the selection's preview; null until it is ready. */
  counts: WslMoveCounts | null
  /** The selection's preview; null while it is being checked. */
  preview: WslMovePreview | null
  /** Listed by the whole-distro preview but not moved, each with why. */
  notMoving: WslMoveNotMovingLine[]
  /** "Not moving" lists refusals, whose copy may ask to check again. */
  notMovingRefused: boolean
  /** Repairs a refused repo's worktree links, then checks the distro again. */
  onRepair?: (repoId: string) => Promise<void>
  blockers: WslMoveBlockerView[]
  onToggle: (ref: WslMoveRowRef, checked: boolean) => void
  onSkip: (refs: WslMoveRowRef[]) => void
  onRecheck: () => void
  onStart: () => void
  onClose: () => void
}

const isSelected = (selected: readonly WslMoveRowRef[], row: WslMoveRowRef): boolean =>
  selected.some((ref) => ref.kind === row.kind && ref.id === row.id)

function countsLine(counts: WslMoveCounts, t: Translate = translate): string {
  return t(
    'wslMove.preview.counts',
    'Projects: {{projects}} · Workspaces: {{workspaces}} · Terminals: {{terminals}} · Chats: {{chats}}',
    { ...counts }
  )
}

export function WslMovePreviewBody(props: WslMovePreviewBodyProps): React.JSX.Element {
  const t = useTranslate()
  const { distro, rows, selected, preview, blockers } = props
  const isOffline = useAppStoreKey('wslBridgeOffline')
  const wayBack = useWslBridgeWayBack()
  const [lastCounts, setLastCounts] = React.useState<WslMoveCounts | null>(props.counts)
  // One target per render: two competing setters would never settle (React #301).
  const nextCounts = selected.length === 0 ? null : (props.counts ?? lastCounts)
  if (nextCounts !== lastCounts) {
    setLastCounts(nextCounts)
  }
  // Keep previous counts dimmed while re-checking the selection so the project list doesn't bounce.
  const shownCounts =
    selected.length > 0 ? (props.counts ?? (preview === null ? lastCounts : null)) : null
  const ready = selected.length > 0 && wslMovePreviewStartable(preview, blockers.length)
  return (
    <>
      <div className="space-y-3 text-sm">
        <p data-testid="wsl-move-why">
          {t(
            'wslMove.preview.whyHost',
            'Work then runs inside Linux, next to your files, so terminals, Git and file changes are faster and more reliable. Your projects don’t change.'
          )}
        </p>
        <p className="text-muted-foreground">
          {t(
            'wslMove.preview.whatHappens',
            'Your files stay where they are. Terminals restart in the same folder; their output, shell history and agent conversations are kept.'
          )}
        </p>
        <p data-testid="wsl-move-chats-stay">{wslMoveChatsStayCopy(t)}</p>
        <Collapse
          open={Boolean(preview?.outcome === 'ready' && preview.browserLoginsNotCarried)}
          className="-mt-3 flow-root"
        >
          {preview?.outcome === 'ready' && preview.browserLoginsNotCarried ? (
            <p className="pt-3" data-testid="wsl-move-browser-logins">
              {wslMoveBrowserLoginsNotCarried(preview.browserLoginsNotCarried, t)}
            </p>
          ) : null}
        </Collapse>
        <Collapse
          open={Boolean(preview?.outcome === 'ready' && preview.relayedPhonesLoseProjects)}
          className="-mt-3 flow-root"
        >
          <p className="pt-3" data-testid="wsl-move-relayed-phones">
            {wslMoveRelayedPhonesCopy(t)}
          </p>
        </Collapse>
        {rows.length > 0 ? (
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">
              {t('wslMove.preview.projects', 'Projects in {{distro}}', { distro })}
            </div>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border scrollbar-sleek">
              {rows.map((row) => {
                const id = `wsl-move-row-${row.kind}-${row.id}`
                return (
                  <li key={id} className="flex items-center gap-2.5 px-3 py-2">
                    <Checkbox
                      id={id}
                      checked={isSelected(selected, row)}
                      onCheckedChange={(checked) => props.onToggle(row, checked === true)}
                    />
                    <label htmlFor={id} className="min-w-0 flex-1 truncate">
                      {row.name}
                    </label>
                    {row.kind === 'folder' ? (
                      <Badge variant="outline">{t('wslMove.preview.folderBadge', 'Folder')}</Badge>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {props.tooMuchForOneMove ? (
              <p className="text-xs text-muted-foreground" data-testid="wsl-move-in-parts">
                {t(
                  'wslMove.preview.inParts',
                  'Together these projects hold too much for one move. Move the checked ones first, then the others.'
                )}
              </p>
            ) : null}
            <Collapse open={Boolean(shownCounts)} className="-mt-1.5 flow-root">
              {shownCounts ? (
                <div
                  className={cn(
                    'pt-1.5 text-xs text-muted-foreground transition-opacity',
                    !props.counts && 'opacity-60'
                  )}
                  data-testid="wsl-move-counts"
                >
                  {countsLine(shownCounts, t)}
                </div>
              ) : null}
            </Collapse>
          </div>
        ) : null}
        <WslMoveNotMovingList lines={props.notMoving} distro={distro} onRepair={props.onRepair} />
        <Collapse open={preview === null && selected.length > 0} className="-mt-3 flow-root">
          <div className="flex items-center gap-2 pt-3 text-xs text-muted-foreground">
            <LoadingSpinner className="size-3.5" />
            {t('wslMove.preview.checking', 'Checking the selected projects…')}
          </div>
        </Collapse>
        <Collapse open={preview?.outcome === 'refused'} className="-mt-3 flow-root">
          {preview?.outcome === 'refused' ? (
            <div className="space-y-3 pt-3">
              <div className="space-y-1 text-destructive" role="alert">
                <p>{wslMoveRefusalMessage(preview, distro, 'preview', t)}</p>
                {preview.reasons?.length ? (
                  <ul className="list-disc space-y-0.5 pl-5 text-xs wrap-anywhere">
                    {preview.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {isOffline ? <p className="text-xs text-muted-foreground">{wayBack}</p> : null}
              {!isOffline && checkBrokeOff(preview) ? (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'wslMove.preview.staysUsable',
                    'You can keep using these projects from Windows in the meantime.'
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
        </Collapse>
        <Collapse open={blockers.length > 0} className="-mt-3 flow-root">
          <div className="pt-3">
            <WslMoveBlockerList
              blockers={blockers}
              usableUntilRestart={preview?.outcome === 'ready' && preview.usableUntilRestart}
              onSkip={props.onSkip}
            />
          </div>
        </Collapse>
      </div>
      <DialogFooter>
        {blockers.length > 0 || preview?.outcome === 'refused' || props.notMovingRefused ? (
          <Button
            type="button"
            variant="outline"
            className="sm:mr-auto"
            disabled={preview === null && selected.length > 0}
            onClick={props.onRecheck}
          >
            {t('wslMove.preview.checkAgain', 'Check again')}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" onClick={props.onClose}>
          {t('wslMove.cancel', 'Cancel')}
        </Button>
        <Button type="button" disabled={!ready} onClick={props.onStart}>
          {selected.length === 1
            ? t('wslMove.preview.moveOne', 'Move 1 project')
            : t('wslMove.preview.moveMany', 'Move {{n}} projects', {
                n: selected.length
              })}
        </Button>
      </DialogFooter>
    </>
  )
}

/** The distro is gone, another one, or doesn't start: Windows can't open its folders either. */
const CLOSED_TO_WINDOWS: ReadonlySet<WslHostFailureReason> = new Set([
  'distro_missing',
  'distro_replaced',
  'distro_start',
  'wsl_not_ready'
])

function checkBrokeOff({ code, detail, hostFailure }: WslMoveRefusal): boolean {
  return (
    detail === 'preview-failed' ||
    (code === 'wsl_move_host_unavailable' && !(hostFailure && CLOSED_TO_WINDOWS.has(hostFailure)))
  )
}

/** A start settles an earlier unfinished move first, so that refusal does not block one. */
function wslMovePreviewStartable(preview: WslMovePreview | null, blockers: number): boolean {
  return preview?.outcome === 'ready'
    ? blockers === 0
    : preview?.code === 'wsl_move_already_in_flight'
}

/** Plain-words lines for what the whole-distro preview lists but will not move. */
export function wslMoveNotMovingLines(
  preview: WslMovePreview,
  nameOf: (ref: WslMoveRowRef) => string,
  distro: string,
  t: Translate = translate
): WslMoveNotMovingLine[] {
  const refused = preview.refused?.map((entry) => ({
    name: nameOf({ kind: entry.kind === 'repo' ? 'repo' : 'folder', id: entry.id }),
    why: wslMoveScopeRefusalReason(entry, t),
    ...(entry.details ? { details: entry.details } : {}),
    ...(entry.kind === 'repo' && entry.outsideFolders
      ? { outside: { repoId: entry.id, ...entry.outsideFolders } }
      : {}),
    ...(entry.kind === 'repo' && wslMoveRefusalRepairable(entry.reason)
      ? { repairRepoId: entry.id }
      : {}),
    ...(entry.hostPath
      ? {
          leftOut: {
            kind: entry.kind === 'repo' ? ('repo' as const) : ('folder' as const),
            id: entry.id,
            hostPath: entry.hostPath,
            onHost: entry.reason === 'host-path-conflict',
            ...(entry.outsideFolders || entry.outsideWorkspaces ? { hasOutsideFolders: true } : {})
          }
        }
      : {})
  }))
  if (preview.outcome !== 'ready') {
    // A refused preview carries why each project can't move when none can.
    return refused ?? []
  }
  return [
    ...preview.heldByHost.map((ref) => ({
      name: nameOf(ref),
      why: t('wslMove.preview.heldByHost', 'Already on the {{distro}} host.', { distro })
    })),
    ...preview.changed.map((ref) => ({
      name: nameOf(ref),
      why: t(
        'wslMove.preview.changed',
        'Moved earlier, then changed here by an older version of Orca. It is not moved again.'
      )
    })),
    ...(refused ?? [])
  ]
}
