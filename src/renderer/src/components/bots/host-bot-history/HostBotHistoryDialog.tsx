// Bots from removed hosts: the coordinator's copies of a gone fleet host's bots, to read, move back
// into use (on this computer or another fleet host) or delete.
import { useAppStoreFields } from '@/store/use-app-store-keys'
import React, { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ownBotHost } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import {
  hostBotCopyCreateParams,
  type HostBotCopy,
  type HostBotCopyHost
} from '../../../../../shared/bots/host-bot-copy'
import type { BotCreateParams } from '../../../../../shared/rpc-contract/bots-params'
import { useRunsOnChoices } from '../../automations/authoring/use-runs-on-choices'
import { botErrorMessage } from '../bot-presentation'
import {
  HostBotHistoryList,
  hostBotCopyKey,
  type HostBotHistoryActions,
  type HostBotMoveTarget
} from './HostBotHistoryList'

type HostCopiesReply = { hosts: HostBotCopyHost[] }

/** The copies this coordinator keeps of gone hosts' bots; null until read. `reload` reads again. */
export function useGoneHostBotCopies(enabled: boolean): {
  hosts: HostBotCopyHost[] | null
  failed: boolean
  reload: () => void
} {
  const [hosts, setHosts] = useState<HostBotCopyHost[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!enabled) {
      return
    }
    let live = true
    callRuntimeRpc<HostCopiesReply>(
      ownBotHost().target,
      'bots.hostCopies.list',
      {},
      { background: true }
    )
      .then((reply) => {
        if (live) {
          setHosts(reply.hosts.filter((host) => host.gone))
          setFailed(false)
        }
      })
      .catch(() => {
        // An Orca without the method, or one that cannot answer now: nothing to offer.
        if (live) {
          setFailed(true)
        }
      })
    return () => {
      live = false
    }
  }, [enabled, revision])
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  return { hosts, failed, reload }
}

export function HostBotHistoryDialogFrame({
  open,
  onOpenChange,
  hosts,
  failed,
  actions
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  hosts: readonly HostBotCopyHost[] | null
  failed: boolean
  actions: HostBotHistoryActions
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="list" scrollable>
        <DialogHeader>
          <DialogTitle>{t('bots.hostHistory.title', 'Bots from removed hosts')}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.hostHistory.description',
              'Orca kept each bot’s purpose, automations and recent runs. Move a bot to use it again; its first chat offers to set up its automations.'
            )}
          </DialogDescription>
        </DialogHeader>
        {failed ? (
          <p className="text-sm text-muted-foreground">
            {t('bots.hostHistory.readFailed', 'Couldn’t read the kept bots.')}
          </p>
        ) : hosts === null ? (
          <div className="flex justify-center py-6">
            <LoadingSpinner className="size-4" />
          </div>
        ) : hosts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('bots.hostHistory.empty', 'No bots from removed hosts.')}
          </p>
        ) : (
          <HostBotHistoryList hosts={hosts} actions={actions} />
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('bots.hostHistory.close', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** What a moved bot is made with: its name, the purpose seeded into SOUL.md and the automations its
 *  first chat offers to set up. */
export function HostBotSeedPreview({ params }: { params: BotCreateParams }): React.JSX.Element {
  const t = useTranslate()
  const rows: { key: string; label: string; value: string }[] = [
    { key: 'name', label: t('bots.hostHistory.seedName', 'Name'), value: params.name ?? '' },
    ...(params.seed
      ? [
          {
            key: 'purpose',
            label: t('bots.hostHistory.seedPurpose', 'Purpose'),
            value: params.seed.purpose
          }
        ]
      : []),
    ...[...new Set(params.seed?.automations ?? [])].map((line) => ({
      key: `automation:${line}`,
      label: t('bots.hostHistory.seedAutomation', 'Offers to set up'),
      value: line
    }))
  ]
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {rows.map(({ key, label, value }) => (
        <React.Fragment key={key}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

/** Opened from the Bots section's + menu while a removed host's bots are kept. */
export function HostBotHistoryDialog({
  open,
  onOpenChange,
  onChanged
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A bot was moved or deleted, so whoever counts them reads again. */
  onChanged?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { hosts, failed, reload } = useGoneHostBotCopies(open)
  const choices = useRunsOnChoices()
  const [busyBotKey, setBusyBotKey] = useState<string | null>(null)
  const movePlaces: HostBotMoveTarget[] = [
    { to: null, label: t('bots.hostHistory.thisComputer', 'This computer') },
    ...(choices ?? []).flatMap((choice) =>
      choice.kind === 'host' && !choice.missing && choice.on
        ? [{ to: choice.on, label: choice.name ?? choice.on }]
        : []
    )
  ]
  const settle = (): void => {
    setBusyBotKey(null)
    reload()
    onChanged?.()
  }
  const onMove = async (copy: HostBotCopy, target: HostBotMoveTarget): Promise<void> => {
    // The copy's text came from the gone host: the owner sees exactly what the new bot starts with.
    const seeded = hostBotCopyCreateParams(copy)
    const confirmed = await confirm({
      title:
        target.to === null
          ? t('bots.hostHistory.moveHereTitle', 'Make {{bot}} on this computer?', {
              bot: seeded.name ?? ''
            })
          : t('bots.hostHistory.moveTitle', 'Make {{bot}} on {{place}}?', {
              bot: seeded.name ?? '',
              place: target.label
            }),
      description: t(
        'bots.hostHistory.moveDescription',
        'A new bot starts with this, and its first chat runs right away.'
      ),
      details: <HostBotSeedPreview params={seeded} />,
      confirmLabel: t('bots.hostHistory.moveConfirm', 'Make bot')
    })
    if (!confirmed) {
      return
    }
    setBusyBotKey(hostBotCopyKey(copy))
    callRuntimeRpc<{ bot: { name: string } }>(ownBotHost().target, 'bots.hostCopies.revive', {
      environmentId: copy.environmentId,
      botId: copy.botId,
      ...(target.to ? { to: target.to } : {})
    })
      .then((reply) => {
        toast.success(
          t('bots.hostHistory.moved', '{{bot}} is on {{place}} now.', {
            bot: reply.bot.name,
            place: target.label
          })
        )
      })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(settle)
  }
  const onDelete = (copy: HostBotCopy): void => {
    void confirm({
      title: t('bots.hostHistory.deleteTitle', 'Delete {{bot}}?', { bot: copy.definition.name }),
      description: t(
        'bots.hostHistory.deleteDescription',
        'Its purpose, automations and kept runs are deleted from this computer. {{host}} is gone, so nothing else holds them.',
        { host: copy.hostName }
      ),
      confirmLabel: t('bots.hostHistory.deleteConfirm', 'Delete bot'),
      confirmVariant: 'destructive'
    }).then((confirmed) => {
      if (!confirmed) {
        return
      }
      setBusyBotKey(hostBotCopyKey(copy))
      callRuntimeRpc(ownBotHost().target, 'bots.hostCopies.delete', {
        environmentId: copy.environmentId,
        botId: copy.botId
      })
        .catch((error: unknown) => toast.error(botErrorMessage(error)))
        .finally(settle)
    })
  }
  return (
    <HostBotHistoryDialogFrame
      open={open}
      onOpenChange={onOpenChange}
      hosts={hosts}
      failed={failed}
      actions={{
        movePlaces,
        busyBotKey,
        onMove: (copy, target) => void onMove(copy, target),
        onDelete
      }}
    />
  )
}

/** The Bots section's way in: re-read as its + menu opens, offered while a removed host's bots are
 *  kept (worker fleet on), and the dialog it opens. */
export function useRemovedHostBots(): {
  onMenuOpenChange: (open: boolean) => void
  open: (() => void) | undefined
  dialog: React.ReactNode
} {
  const workerFleetOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalWorkerFleet === true
  )
  const kept = useGoneHostBotCopies(workerFleetOn)
  const [dialogOpen, setDialogOpen] = useState(false)
  return {
    onMenuOpenChange: (open) => {
      if (open && workerFleetOn) {
        kept.reload()
      }
    },
    open: kept.hosts?.some((host) => host.bots.length > 0) ? () => setDialogOpen(true) : undefined,
    dialog: dialogOpen ? (
      <HostBotHistoryDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onChanged={kept.reload}
      />
    ) : null
  }
}
