// A run's phase as the server computed it: an inline status chip, never a decision of ours.
import React from 'react'
import { Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { RunSummary } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { cloudBotPhaseLabel, cloudBotPhaseTone } from './cloud-bot-run-copy'

const TONE_CLASS = {
  neutral: 'text-muted-foreground',
  working: 'text-foreground',
  attention: 'text-status-warning-text',
  done: 'text-status-success',
  failed: 'text-destructive'
} as const

export function CloudBotPhaseBadge({ phase }: { phase: RunSummary['phase'] }): React.JSX.Element {
  const t = useTranslate()
  const tone = cloudBotPhaseTone(phase)
  return (
    <Badge variant="outline" className={cn('gap-1 font-medium', TONE_CLASS[tone])}>
      {tone === 'working' ? (
        <Loader2 aria-hidden className="size-3 animate-spin motion-reduce:animate-none" />
      ) : (
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
      )}
      {cloudBotPhaseLabel(phase, t)}
    </Badge>
  )
}
