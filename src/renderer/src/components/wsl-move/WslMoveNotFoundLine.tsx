import React, { useState } from 'react'
import { toast } from 'sonner'
import { CircleAlert } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useAppStore } from '@/store'
import type {
  WslMoveAddOnHostResult,
  WslMoveNewDistroProject,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { refetchWslMoveHostCatalogs } from './wsl-move-host-catalog-refresh'

// The line stays one line's worth; the rest are counted in the number.
const NAMES_SHOWN = 5

export function wslMoveProjectNames(projects: readonly WslMoveNewDistroProject[]): string {
  const shown = projects.slice(0, NAMES_SHOWN).map(({ name }) => name)
  return projects.length > NAMES_SHOWN ? `${shown.join(', ')}, …` : shown.join(', ')
}

const isOpen = (project: WslMoveNewDistroProject): boolean =>
  project.folder === 'missing' ? !project.removed : !project.added

/** Whether a record names projects the user has not removed or added yet, whatever its state. */
export function hasOpenWslMoveNewDistroProjects(
  record: Pick<WslMoveOrchestratorRecord, 'newDistroProjects'> | undefined
): boolean {
  return record?.newDistroProjects?.projects.some(isOpen) ?? false
}

function missingText(t: Translate, distro: string, projects: readonly WslMoveNewDistroProject[]) {
  const names = wslMoveProjectNames(projects)
  return projects.length === 1
    ? t(
        'wslMove.orchestrator.notFoundOne',
        "1 project wasn't found in the new {{distro}}: {{names}}",
        {
          distro,
          names
        }
      )
    : t(
        'wslMove.orchestrator.notFoundMany',
        "{{n}} projects weren't found in the new {{distro}}: {{names}}",
        { n: projects.length, distro, names }
      )
}

function presentText(t: Translate, distro: string, projects: readonly WslMoveNewDistroProject[]) {
  const names = wslMoveProjectNames(projects)
  return projects.length === 1
    ? t(
        'wslMove.orchestrator.notAddedOne',
        "1 project is in {{distro}} but wasn't added to its host: {{names}}",
        { distro, names }
      )
    : t(
        'wslMove.orchestrator.notAddedMany',
        "{{n}} projects are in {{distro}} but weren't added to its host: {{names}}",
        { n: projects.length, distro, names }
      )
}

async function removeNotFound(distro: string): Promise<void> {
  await window.api.wslMove.orchestratorUserAction({ distro, action: 'remove-not-found' })
  await useAppStore.getState().fetchWslMovedProjects()
}

function addOnHostFailure(
  t: Translate,
  distro: string,
  result: Extract<WslMoveAddOnHostResult, { outcome: 'failed' }>
): string {
  if (result.reason === 'move-running') {
    return t(
      'wslMove.orchestrator.addOnHostMoveRunning',
      'A move to the {{distro}} host is running. Try Add on host again when it finishes.',
      { distro }
    )
  }
  if (result.reason === 'host-outdated') {
    return t(
      'wslMove.orchestrator.addOnHostUpdate',
      'Update Orca in {{distro}}, then try Add on host again.',
      { distro }
    )
  }
  return t(
    'wslMove.orchestrator.addOnHostFailed',
    "Couldn't add the projects on the {{distro}} host, so nothing changed. Try again.",
    { distro }
  )
}

/** Main re-adds them on the host under the ids they moved with, so their chats and sessions resolve. */
async function addOnHost(
  t: Translate,
  distro: string,
  projects: readonly WslMoveNewDistroProject[]
): Promise<void> {
  const result = await window.api.wslMove.addOnHost({
    distro,
    projects: projects.map(({ kind, id }) => `${kind}:${id}`)
  })
  if (result.outcome === 'failed') {
    toast.error(addOnHostFailure(t, distro, result), { description: result.detail })
    return
  }
  // The host's catalog changed without a host-list or window change, so nothing else refetches it.
  refetchWslMoveHostCatalogs()
}

function Line({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-xs">
      <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-muted-foreground">{text}</div>
        {children}
      </div>
    </div>
  )
}

/** R38: the moved projects the user's Move to a replaced distro's host could not re-take. */
export function WslMoveNotFoundLine({
  distro,
  projects
}: {
  distro: string
  projects: readonly WslMoveNewDistroProject[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const [confirming, setConfirming] = useState(false)
  const [adding, setAdding] = useState(false)
  const missing = projects.filter((project) => project.folder === 'missing' && !project.removed)
  const present = projects.filter((project) => project.folder === 'present' && !project.added)
  if (missing.length === 0 && present.length === 0) {
    return null
  }
  return (
    <div className="space-y-2" data-testid="wsl-move-not-found">
      {present.length > 0 ? (
        <Line text={presentText(t, distro, present)}>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={adding}
            onClick={() => {
              setAdding(true)
              void addOnHost(t, distro, present)
                .catch(console.error)
                .finally(() => setAdding(false))
            }}
          >
            {t('wslMove.orchestrator.addOnHost', 'Add on host')}
          </Button>
        </Line>
      ) : null}
      {missing.length > 0 ? (
        <Line text={missingText(t, distro, missing)}>
          <Button type="button" size="xs" variant="outline" onClick={() => setConfirming(true)}>
            {t('wslMove.orchestrator.removeNotFound', 'Remove from Orca')}
          </Button>
        </Line>
      ) : null}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>
              {t('wslMove.orchestrator.removeNotFoundTitle', 'Remove these projects from Orca?')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'wslMove.orchestrator.removeNotFoundBody',
                '{{names}} will no longer be listed, and their read-only chats on this computer are hidden with them. Nothing in {{distro}} or on disk is deleted.',
                { names: wslMoveProjectNames(missing), distro }
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              {t('wslMove.orchestrator.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setConfirming(false)
                void removeNotFound(distro).catch(console.error)
              }}
            >
              {t('wslMove.orchestrator.removeNotFound', 'Remove from Orca')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
