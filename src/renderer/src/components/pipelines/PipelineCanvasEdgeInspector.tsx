import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  PipelineJson,
  PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import type {
  PipelineCondition,
  PipelineEdge
} from '../../../../shared/pipelines/v3/pipeline-conditions'
import { jsonObject, jsonString } from './workflow-canvas-document'
import type { CanvasNode } from './workflow-canvas-graph'
import { CanvasChoice, CanvasJsonField, CanvasTextField } from './PipelineCanvasFields'

const stagePrefix = 'stage:'
const endPrefix = 'end:'

export function PipelineCanvasEdgeInspector({
  node,
  index,
  invalidField,
  nodes,
  onChange,
  onSelect
}: {
  node: CanvasNode
  index: number
  invalidField?: string
  nodes: readonly CanvasNode[]
  onChange: (update: PipelineJsonObject) => void
  onSelect: (edge?: number, edgeId?: string) => void
}) {
  const t = useTranslate()
  const edges = Array.isArray(node.raw.edges) ? node.raw.edges : []
  const edge = jsonObject(edges[index])
  const id = jsonString(edge.id)
  const to = jsonObject(edge.to)
  const when = jsonObject(edge.when)
  const whenKind = jsonString(when.op) || (edge.when === undefined ? 'always' : 'unknown')
  const options = new Map<string, string>()
  for (const candidate of nodes) {
    if (candidate.id) {
      options.set(`${stagePrefix}${candidate.id}`, candidate.id)
    }
  }
  options.set(`${endPrefix}completed`, t('pipelines.canvas.completed', 'End · completed'))
  options.set(`${endPrefix}failed`, t('pipelines.canvas.failed', 'End · failed'))
  const target = to.stageId
    ? `${stagePrefix}${jsonString(to.stageId)}`
    : to.end
      ? `${endPrefix}${jsonString(to.end)}`
      : ''
  if (target && !options.has(target)) {
    options.set(
      target,
      t('pipelines.canvas.missingTarget', 'Missing · {{id}}', {
        id: jsonString(to.stageId) || jsonString(to.end)
      })
    )
  }

  function change(update: PipelineJsonObject, removeCondition = false) {
    const next = { ...edge, ...update }
    if (removeCondition) {
      delete next.when
    }
    onChange({ edges: edges.map((item, i) => (i === index ? next : item)) })
  }

  function move(offset: number) {
    const next = edges.slice()
    const other = index + offset
    if (other >= 0 && other < next.length) {
      const [moved] = next.splice(index, 1)
      next.splice(other, 0, moved)
      onChange({ edges: next })
      onSelect(other, id)
    }
  }

  function setCondition(op: PipelineCondition['op'] | 'always') {
    if (op === 'always') {
      change({}, true)
      return
    }
    const { value, ...other } = when
    const key = jsonString(when.key)
    const condition: PipelineCondition =
      op === 'present'
        ? { op, key }
        : op === 'ge'
          ? { op, key, value: typeof value === 'number' ? value : 0 }
          : { op, key, value: typeof value === 'object' ? null : (value ?? null) }
    change({ when: { ...other, ...condition } })
  }

  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-sm font-semibold">{t('pipelines.canvas.transition', 'Transition')}</h4>
        <p className="break-all font-mono text-xs text-muted-foreground">{id}</p>
      </div>
      <CanvasChoice<PipelineEdge['on']>
        label={t('pipelines.canvas.outcome', 'Outcome')}
        value={jsonString(edge.on)}
        invalid={invalidField === 'on'}
        options={[
          ['accepted', t('pipelines.canvas.accepted', 'Accepted')],
          ['failed', t('pipelines.canvas.provedFailure', 'Proved failure')]
        ]}
        onChange={(on) => change({ on })}
      />
      <CanvasChoice
        label={t('pipelines.canvas.destination', 'Destination')}
        value={target}
        invalid={invalidField === 'to' || invalidField?.startsWith('to.')}
        diagnosticPath="to"
        options={[...options]}
        onChange={(choice) => {
          const { stageId: _stage, end: _end, ...other } = to
          change({
            to: choice.startsWith(stagePrefix)
              ? { ...other, stageId: choice.slice(stagePrefix.length) }
              : { ...other, end: choice.slice(endPrefix.length) }
          })
        }}
      />
      <CanvasChoice<PipelineCondition['op'] | 'always'>
        label={t('pipelines.canvas.predicate', 'Condition')}
        value={whenKind}
        invalid={invalidField === 'when' || invalidField === 'when.op'}
        options={[
          ['always', t('pipelines.canvas.always', 'Always')],
          ['present', t('pipelines.canvas.present', 'Output key is present')],
          ['eq', t('pipelines.canvas.equals', 'Output equals')],
          ['ge', t('pipelines.canvas.atLeast', 'Output is at least')]
        ]}
        onChange={setCondition}
      />
      {edge.when !== undefined && (
        <CanvasTextField
          label={t('pipelines.canvas.outputKey', 'Output key')}
          value={jsonString(when.key)}
          invalid={invalidField === 'when.key'}
          code
          onChange={(key) => change({ when: { ...when, key } })}
        />
      )}
      {(whenKind === 'eq' || whenKind === 'ge') && (
        <CanvasJsonField
          key={JSON.stringify(when.value ?? null)}
          label={t('pipelines.canvas.operand', 'Comparison value (JSON)')}
          value={when.value ?? null}
          onChange={(value: PipelineJson) => change({ when: { ...when, value } })}
        />
      )}
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={index === 0} onClick={() => move(-1)}>
          <ArrowUp /> {t('pipelines.canvas.moveEarlier', 'Move earlier')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={index === edges.length - 1}
          onClick={() => move(1)}
        >
          <ArrowDown /> {t('pipelines.canvas.moveLater', 'Move later')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onChange({ edges: edges.filter((_, i) => i !== index) })
            onSelect()
          }}
        >
          <Trash2 /> {t('pipelines.canvas.removeTransition', 'Remove transition')}
        </Button>
      </div>
    </div>
  )
}
