import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { getAgentSettingsRowId } from '../agent-settings-navigation'
import { AgentCatalogRow, type AgentCatalogRowViewProps } from './AgentCatalogRow'
import {
  createAgentCatalogRowHost,
  type AgentCatalogRowHost as RowHost
} from './agent-catalog-row-placement'

export function AgentCatalogRowHost({
  registry,
  sortable,
  row
}: {
  registry: Map<TuiAgent, RowHost>
  sortable: boolean
  row: AgentCatalogRowViewProps
}): React.ReactPortal {
  const t = useTranslate()
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging
  } = useSortable({ id: row.agentId, disabled: { draggable: !sortable, droppable: !sortable } })
  const [host] = useState(() => {
    const rowHost = createAgentCatalogRowHost()
    rowHost.element.id = getAgentSettingsRowId(row.agentId)
    return rowHost
  })
  useLayoutEffect(() => {
    registry.set(row.agentId, host)
    return () => {
      registry.delete(row.agentId)
      // StrictMode replays layout effects when a keyed row moves; keep its connected host through replay.
      queueMicrotask(() => {
        if (registry.get(row.agentId) !== host) {
          host.element.remove()
        }
      })
    }
  }, [host, registry, row.agentId])
  return createPortal(
    <div
      ref={setNodeRef}
      className={isDragging ? 'relative z-10 bg-card opacity-80' : undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <AgentCatalogRow
        {...row}
        orderHandle={
          sortable && (
            <Button
              ref={setActivatorNodeRef}
              type="button"
              variant="ghost-inset"
              size="icon-xs"
              className="-mx-1 size-6 touch-none cursor-grab text-muted-foreground active:cursor-grabbing"
              {...attributes}
              {...listeners}
              aria-label={t('agentPicker.reorderAgent', 'Reorder {{agent}}', { agent: row.label })}
            >
              <GripVertical className="size-4" aria-hidden="true" />
            </Button>
          )
        }
      />
    </div>,
    host.element,
    row.agentId
  )
}
