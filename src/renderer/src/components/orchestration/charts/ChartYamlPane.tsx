import React, { memo, useMemo } from 'react'
import { AlertCircle, Check } from 'lucide-react'
import type { OrchestrationChartBlueprint } from '../../../../../shared/orchestration/charts/chart-schema'
import {
  parseChartFromYaml,
  serializeChartToYaml
} from '../../../../../shared/orchestration/charts/chart-yaml-codec'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { ChartYamlDraftEdit } from './chart-editor-draft-state'

type ChartYamlPaneProps = {
  blueprint: OrchestrationChartBlueprint
  readOnly: boolean
  yamlEdit: ChartYamlDraftEdit | null
  onYamlEditChange: (next: ChartYamlDraftEdit | null) => void
  onApplyYaml: (next: OrchestrationChartBlueprint, yamlEdit: ChartYamlDraftEdit) => void
  onClose: () => void
}

function ChartYamlPaneInner({
  blueprint,
  readOnly,
  yamlEdit,
  onYamlEditChange,
  onApplyYaml,
  onClose
}: ChartYamlPaneProps): React.JSX.Element {
  const t = useTranslate()
  const serialized = useMemo(() => serializeChartToYaml(blueprint), [blueprint])
  const dirtyLocal = yamlEdit !== null && yamlEdit.base === serialized
  const draftText = dirtyLocal ? yamlEdit.text : serialized
  const errors = dirtyLocal ? yamlEdit.errors : []
  const isUnapplied = dirtyLocal && yamlEdit.unapplied === true

  const handleChange = (nextRaw: string) => {
    const parsed = parseChartFromYaml(nextRaw, {
      fallbackMeta: {
        id: blueprint.id,
        slug: blueprint.slug,
        scope: blueprint.scope,
        projectId: blueprint.projectId,
        updatedAt: blueprint.updatedAt
      }
    })
    if (!parsed.ok) {
      onYamlEditChange({ base: serialized, text: nextRaw, errors: parsed.errors })
      return
    }
    const nextSerialized = serializeChartToYaml(parsed.blueprint)
    onApplyYaml(parsed.blueprint, { base: nextSerialized, text: nextRaw, errors: [] })
  }

  return (
    <section
      aria-label={t('orchestrationCharts.yaml.title', 'YAML definition')}
      className="flex h-full w-80 shrink-0 flex-col border-l border-border bg-card"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-foreground">
            {t('orchestrationCharts.yaml.heading', 'Chart YAML')}
          </span>
          {errors.length === 0 && !isUnapplied ? (
            <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
              <Check className="size-3" />
              {t('orchestrationCharts.yaml.synced', 'Synced')}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {dirtyLocal ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => onYamlEditChange(null)}>
              {t('orchestrationCharts.yaml.reset', 'Reset')}
            </Button>
          ) : null}
          <Button type="button" size="xs" variant="ghost" onClick={onClose}>
            {t('orchestrationCharts.yaml.hide', 'Hide')}
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col bg-editor-surface p-2.5">
        <Textarea
          variant="code"
          readOnly={readOnly}
          value={draftText}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={() => {
            if (errors.length === 0 && yamlEdit !== null && !yamlEdit.unapplied) {
              onYamlEditChange(null)
            }
          }}
          aria-invalid={errors.length > 0 || undefined}
          className="min-h-0 flex-1 resize-none"
        />
      </div>

      {errors.length > 0 ? (
        <div className="scrollbar-sleek max-h-36 space-y-1 overflow-y-auto border-t border-border bg-background p-2.5 text-xs text-destructive">
          {errors.map((err) => (
            <div
              key={`${err.path}:${err.line ?? 'none'}:${err.message}`}
              className="flex items-start gap-1.5"
            >
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {err.line !== undefined
                  ? t('orchestrationCharts.yaml.linePrefix', 'Line {{line}}: ', { line: err.line })
                  : ''}
                {err.path !== '$' ? `${err.path}: ` : ''}
                {err.message}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

export const ChartYamlPane = memo(ChartYamlPaneInner)
