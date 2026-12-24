import { errorMessage } from '#shared/errors/error-message'
import { useState } from 'react'
import { toast } from 'sonner'
import { ChevronRight, Copy, Download, RotateCw, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import type { JoinablePoolDetails } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import { joinablePoolDetailsText } from '../../../../../shared/orchestration/fleet-dashboard/worker-join-display'
import type { WorkerJoin } from './use-worker-join'
import { copyText } from './worker-join-labels'
import { PoolInstallCommandBlock } from './PoolInstallCommandBlock'

type SaveRequest = { suggestedName: string; content: string; encoding: 'utf8' | 'base64' }

/** Saves a file the coordinator gave; whether it was saved, or why not. */
async function saveFile(request: SaveRequest | null): Promise<'saved' | 'canceled' | 'refused'> {
  if (!request) {
    return 'refused'
  }
  const saved = await window.api.fs.saveDownloadedFile(request)
  return saved.canceled ? 'canceled' : 'saved'
}

/** Install the pool with one copied helm command; GitOps files, link rotation and details under Advanced. */
export function JoinablePoolActions({
  details,
  join
}: {
  details: JoinablePoolDetails
  join: WorkerJoin
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const { pool } = details
  const chart = join.image?.workerChart ?? null
  const current = join.image?.workerImage ?? null
  const poolLinks = (join.links.items ?? []).filter(
    (link) => link.kind === 'pool' && link.pool === pool.name && !link.revokedAt
  )
  const run = (work: () => Promise<void>): void => {
    setBusy(true)
    void work()
      .catch((error: unknown) =>
        toast.error(
          t('fleet.join.card.actionFailed', 'Could not finish: {{reason}}', {
            reason: errorMessage(error)
          })
        )
      )
      .then(() => setBusy(false))
  }
  const saveValues = async (): Promise<void> => {
    const values = await join.readValues(pool.name)
    const outcome = await saveFile(
      values ? { suggestedName: values.fileName, content: values.yaml, encoding: 'utf8' } : null
    )
    if (outcome === 'saved') {
      toast.success(
        t(
          'fleet.join.card.valuesSaved',
          'Saved. Put the pool link in Secret {{secret}} (key link) yourself; the values hold no secret.',
          { secret: `${pool.name}-join` }
        )
      )
    }
  }
  const saveArchive = async (): Promise<void> => {
    const bundle = await join.readBundle(pool.name)
    const outcome = await saveFile(
      bundle ? { suggestedName: bundle.fileName, content: bundle.base64, encoding: 'base64' } : null
    )
    if (outcome === 'saved') {
      toast.success(
        t('fleet.join.card.saved', 'Saved. Apply the Secret, then helm install (see README.md).')
      )
    }
  }
  const rotate = async (): Promise<void> => {
    for (const link of poolLinks) {
      await join.revokeLink(link.id)
    }
    toast.success(
      t(
        'fleet.join.card.rotated',
        'Pool links revoked. Joined pods stay; copy the install command again and run it so new pods can join.'
      )
    )
  }
  const copyUpgrade = async (): Promise<void> => {
    const command = await join.readUpgradeCommand(pool.name)
    if (command !== null && (await copyText(command))) {
      toast.success(
        t(
          'fleet.join.card.upgradeCopied',
          'Upgrade command copied. Run it where helm reaches the cluster; the badge clears once the manager runs the new values.'
        )
      )
    }
  }
  const running = details.manager?.chart ?? null
  const upgradeOffered =
    (details.needsHelmUpgrade?.length ?? 0) > 0 ||
    (!!running && !!chart && running.chartVersion !== chart.version)
  const switchImage =
    current && current.image !== pool.image
      ? async (): Promise<void> => {
          const { createdAt: _createdAt, ...input } = pool
          if (await join.updatePool({ ...input, image: current.image })) {
            toast.success(
              t(
                'fleet.join.card.imageUpdatedUpgrade',
                'Image updated. Copy the upgrade command and run it to roll it out.'
              )
            )
          }
        }
      : null
  return (
    <div className="mt-3 grid gap-2">
      {chart ? <PoolInstallCommandBlock pool={pool} join={join} disabled={busy} /> : null}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {upgradeOffered ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !chart}
            onClick={() => run(copyUpgrade)}
          >
            <Terminal className="size-3.5" />
            {t('fleet.join.card.copyUpgrade', 'Copy upgrade command')}
          </Button>
        ) : null}
        {switchImage ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(switchImage)}>
            {t('fleet.join.card.useCurrentImage', 'Use current worker image')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {chart
          ? t(
              'fleet.join.card.installHint',
              'One helm command makes the namespace, the join Secret and the pods; they join this coordinator by themselves. The pool link is a secret: Show reveals one, and each copy makes a new single-use link.'
            )
          : t(
              'fleet.join.card.noChart',
              'No worker chart known here. Set one with `orca orchestration worker-chart-set --chart oci://... --chart-version <version>`, or use the archive under Advanced.'
            )}
      </p>
      <Collapsible>
        <CollapsibleTrigger variant="row" className="justify-start">
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
          />
          {t('fleet.join.pool.advanced', 'Advanced')}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(saveValues)}>
              <Download className="size-3.5" />
              {t('fleet.join.card.downloadValues', 'Download values.yaml')}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(saveArchive)}>
              <Download className="size-3.5" />
              {t('fleet.join.card.download', 'Download archive')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || poolLinks.length === 0}
              onClick={() => run(rotate)}
            >
              <RotateCw className="size-3.5" />
              {t('fleet.join.card.rotate', 'Rotate link')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void copyText(joinablePoolDetailsText(details)).then((ok) =>
                  ok
                    ? toast.success(t('fleet.join.card.copied', 'Pool details copied'))
                    : toast.error(t('fleet.join.copyFailed', 'Could not reach the clipboard.'))
                )
              }
            >
              <Copy className="size-3.5" />
              {t('fleet.join.card.copy', 'Copy details')}
            </Button>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
