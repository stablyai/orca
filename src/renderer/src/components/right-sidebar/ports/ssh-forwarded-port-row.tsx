import React, { useCallback, useState } from 'react'
import { Copy, ExternalLink, Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useMountedRef } from '@/hooks/useMountedRef'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { usePortOpenBrowserTooltipLabel } from '@/lib/workspace-ports/workspace-port-browser-open'
import {
  addressForPortForwardEntry,
  advertisedBrowserUrlForForwardedRow
} from '@/lib/workspace-ports/workspace-port-urls'
import type { PortForwardEntry } from '#shared/remote-runtime/ssh/ssh-types'
import { useTranslate } from '@/i18n/use-translate'
import { copyPortText } from './copy-port-text'
import { PortRowAction } from './port-row-action'
import { removePortForward, type PortForwardOwner } from './port-forward-owner'

export function SshForwardedPortRow({
  owner,
  entry,
  onEdit,
  onOpenInBrowser
}: {
  owner: PortForwardOwner
  entry: PortForwardEntry
  onEdit: () => void
  onOpenInBrowser: (event?: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [removing, setRemoving] = useState(false)
  const mountedRef = useMountedRef()
  const forwardedAddress = addressForPortForwardEntry(entry)

  const handleRemove = useCallback(async () => {
    setRemoving(true)
    try {
      await removePortForward(owner, entry.id)
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
    }
    if (mountedRef.current) {
      setRemoving(false)
    }
  }, [entry.id, mountedRef, owner])

  const handleCopy = useCallback(() => {
    void copyPortText(forwardedAddress)
  }, [forwardedAddress])

  const advertisedBrowserUrl = advertisedBrowserUrlForForwardedRow(entry)
  const openBrowserLabel = t(
    'auto.components.right.sidebar.PortsPanel.b22b128b2a',
    'Open in Browser'
  )
  const openBrowserTitle = usePortOpenBrowserTooltipLabel(
    advertisedBrowserUrl
      ? t('auto.components.right.sidebar.PortsPanel.75aeea592f', 'Open {{value0}} in Browser', {
          value0: advertisedBrowserUrl
        })
      : openBrowserLabel
  )
  const copyLabel = t('auto.components.right.sidebar.PortsPanel.1004af16ab', 'Copy {{value0}}', {
    value0: forwardedAddress
  })
  const editLabel = t('auto.components.right.sidebar.PortsPanel.b3548e59f4', 'Edit')
  const removeLabel = t('auto.components.right.sidebar.PortsPanel.e740075063', 'Remove')

  return (
    <div className="group flex items-center gap-2 py-1 px-1 -mx-1 rounded hover:bg-accent/50 transition-colors">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          {entry.label && (
            <span className="text-xs font-medium text-foreground truncate">{entry.label}</span>
          )}
          <span
            className={cn(
              'text-xs text-muted-foreground truncate',
              !entry.label && 'text-foreground'
            )}
          >
            :{entry.localPort} → :{entry.remotePort}
          </span>
        </div>
        {advertisedBrowserUrl && (
          <div className="text-[11px] text-muted-foreground/70 truncate">
            {t('auto.components.right.sidebar.PortsPanel.de349d4560', 'opens {{value0}}', {
              value0: advertisedBrowserUrl
            })}
          </div>
        )}
      </div>
      <TooltipProvider>
        <div className="flex items-center gap-0.5 can-hover:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          <PortRowAction
            label={openBrowserTitle}
            tooltipClassName="max-w-80 wrap-anywhere"
            onPress={onOpenInBrowser}
          >
            <ExternalLink size={13} />
          </PortRowAction>
          <PortRowAction label={copyLabel} onPress={handleCopy}>
            <Copy size={13} />
          </PortRowAction>
          <PortRowAction label={editLabel} onPress={() => onEdit()}>
            <Pencil size={13} />
          </PortRowAction>
          <PortRowAction
            label={removeLabel}
            disabled={removing}
            onPress={() => void handleRemove()}
          >
            <Trash2 size={13} />
          </PortRowAction>
        </div>
      </TooltipProvider>
    </div>
  )
}
