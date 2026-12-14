import React from 'react'
import { ShieldAlert } from 'lucide-react'
import type { ChartRefusalRecord } from '../../../../../shared/orchestration/charts/chart-live-types'
import { Badge } from '@/components/ui/badge'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'

type ChartRefusalsDrawerProps = {
  open: boolean
  refusals: readonly ChartRefusalRecord[]
  onOpenChange: (open: boolean) => void
}

export function ChartRefusalsDrawer({
  open,
  refusals,
  onOpenChange
}: ChartRefusalsDrawerProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right">
        <div className="border-b border-border">
          <SheetHeader>
            <SheetTitle>
              <span className="inline-flex items-center gap-2">
                <ShieldAlert className="size-4" />
                {t('orchestrationCharts.refusals.title', 'Hierarchy routing refusals')}
              </span>
            </SheetTitle>
            <SheetDescription>
              {t(
                'orchestrationCharts.refusals.description',
                'Attempts by agents to bypass hierarchy manager/report channels are blocked and logged here.'
              )}
            </SheetDescription>
          </SheetHeader>
        </div>

        <div className="scrollbar-sleek flex-1 space-y-2 overflow-y-auto p-4">
          {refusals.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'orchestrationCharts.refusals.empty',
                'No routing refusals recorded for this run.'
              )}
            </p>
          ) : (
            refusals.map((refusal) => (
              <div
                key={refusal.id}
                className="space-y-1.5 rounded-lg border border-border bg-card p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <span>{refusal.fromSeatId ?? refusal.fromHandle}</span>
                    <span className="text-muted-foreground">→</span>
                    <span>{refusal.toSeatId ?? refusal.toHandle}</span>
                  </div>
                  <Badge variant="compactOutline">{refusal.attemptedAction}</Badge>
                </div>
                <p className="text-muted-foreground">{refusal.reason}</p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <span className="font-mono">
                    {t('orchestrationCharts.refusals.expected', 'Route: {{route}}', {
                      route: refusal.expectedRoute
                    })}
                  </span>
                  <span>{refusal.createdAt}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
