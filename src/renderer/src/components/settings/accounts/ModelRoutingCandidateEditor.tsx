import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import type { RoutingCandidate } from '../../../../../shared/agent-accounts/model-routing-policy'
import { useTranslate } from '@/i18n/use-translate'

export function ModelRoutingCandidateEditor({
  candidate,
  busy,
  change,
  remove
}: {
  candidate: RoutingCandidate
  busy: boolean
  change: (patch: Partial<RoutingCandidate>) => void
  remove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 grow basis-48 space-y-1">
          <Label htmlFor={`${candidate.id}-provider`}>
            {t('accounts.modelRouting.provider', 'Provider')}
          </Label>
          <Select
            value={candidate.provider}
            disabled={busy}
            onValueChange={(provider) => {
              if (provider === 'codex' || provider === 'claude' || provider === 'gemini') {
                change({ provider })
              }
            }}
          >
            <SelectTrigger
              id={`${candidate.id}-provider`}
              className="w-full"
              aria-label={t('accounts.modelRouting.provider', 'Provider')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {['claude', 'codex', 'gemini'].map((provider) => (
                <SelectItem value={provider} key={provider}>
                  {provider}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 grow basis-48 space-y-1">
          <Label htmlFor={`${candidate.id}-model`}>
            {t('accounts.modelRouting.model', 'Model ID')}
          </Label>
          <Input
            id={`${candidate.id}-model`}
            value={candidate.model}
            disabled={busy}
            onChange={(event) => change({ model: event.target.value })}
          />
        </div>
        <div className="min-w-0 grow basis-48 space-y-1">
          <Label htmlFor={`${candidate.id}-quality`}>
            {t('accounts.modelRouting.quality', 'Validated quality')}
          </Label>
          <Select
            value={String(candidate.quality)}
            disabled={busy}
            onValueChange={(quality) => change({ quality: Number(quality) })}
          >
            <SelectTrigger
              id={`${candidate.id}-quality`}
              className="w-full"
              aria-label={t('accounts.modelRouting.quality', 'Validated quality')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[
                t('accounts.modelRouting.mechanical', 'Mechanical'),
                t('accounts.modelRouting.routine', 'Routine'),
                t('accounts.modelRouting.strong', 'Strong'),
                t('accounts.modelRouting.best', 'Best')
              ].map((label, i) => (
                <SelectItem key={label} value={String(i + 1)}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 grow basis-48 space-y-1">
          <Label htmlFor={`${candidate.id}-cost`}>
            {t('accounts.modelRouting.cost', 'Relative usage cost')}
          </Label>
          <Input
            id={`${candidate.id}-cost`}
            type="number"
            min="0.01"
            step="0.01"
            value={candidate.relativeCost}
            disabled={busy}
            onChange={(event) => change({ relativeCost: Number(event.target.value) })}
          />
        </div>
        <div className="min-w-0 grow basis-48 space-y-1">
          <Label htmlFor={`${candidate.id}-effort`}>
            {t('accounts.modelRouting.effort', 'Effort (optional)')}
          </Label>
          <Input
            id={`${candidate.id}-effort`}
            value={candidate.effort ?? ''}
            disabled={busy}
            onChange={(event) => change({ effort: event.target.value || undefined })}
          />
        </div>
        <div className="min-w-0 grow basis-48 space-y-1">
          <Label htmlFor={`${candidate.id}-evidence`}>
            {t('accounts.modelRouting.evidence', 'Validation evidence')}
          </Label>
          <Input
            id={`${candidate.id}-evidence`}
            placeholder={t(
              'accounts.modelRouting.evidencePlaceholder',
              'Test result or review reference'
            )}
            value={candidate.evidence}
            disabled={busy}
            onChange={(event) => change({ evidence: event.target.value })}
          />
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <Label className="flex items-center">
          <Switch
            checked={candidate.approved}
            disabled={busy}
            onCheckedChange={(approved) => change({ approved })}
          />
          {t('accounts.modelRouting.approved', 'Approved for routing')}
        </Label>
        <Button variant="ghost" size="sm" disabled={busy} onClick={remove}>
          {t('common.remove', 'Remove')}
        </Button>
      </div>
    </div>
  )
}
