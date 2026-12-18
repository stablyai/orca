// Dock composer styling keyed by `composerPart` (spec) or omp's `omp.composer.*` roles, applied by whichever kind draws the part.
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { readString } from '../../../../../shared/tsp/tsp-prop-readers'

const CLICKABLE_CHIP =
  'cursor-pointer rounded-md px-1.5 transition-colors hover:bg-accent hover:text-accent-foreground'

const COMPOSER_PART_CLASS: Readonly<Record<string, string>> = {
  composer:
    'gap-1.5 rounded-xl border border-chat-composer-border bg-chat-composer-surface px-2.5 pt-2.5 pb-1.5 text-chat-foreground shadow-xs',
  line: 'min-h-6 items-start text-sm',
  bar: 'min-h-7 items-center gap-1.5 text-xs text-muted-foreground',
  model: `h-6 items-center gap-1 text-xs font-medium text-foreground ${CLICKABLE_CHIP}`,
  usage: `flex h-6 items-center text-xs tabular-nums text-muted-foreground ${CLICKABLE_CHIP}`,
  rate: 'text-xs tabular-nums text-muted-foreground',
  effort: 'text-xs',
  extras: 'min-w-0 text-xs text-muted-foreground',
  attachments: 'flex-wrap gap-1.5',
  chips: 'flex-wrap gap-1.5',
  crumb: 'items-center gap-1 text-xs text-muted-foreground',
  exit: `h-6 items-center text-xs text-muted-foreground ${CLICKABLE_CHIP}`,
  actions: 'items-center gap-1',
  'fold-row': 'items-center gap-2 text-xs text-muted-foreground',
  send: 'ml-auto cursor-pointer',
  mode: 'items-center gap-1 text-2xs font-semibold tracking-wider text-muted-foreground uppercase',
  to: 'items-center gap-1.5 text-xs text-muted-foreground',
  context: 'px-0.5'
}

// omp names its composer parts by role; `omp.editor` is the composer card itself.
const OMP_ROLE_PART: Readonly<Record<string, string>> = {
  'omp.editor': 'composer',
  'omp.composer.line': 'line',
  'omp.composer.bar': 'bar',
  'omp.composer.model': 'model',
  'omp.composer.usage': 'usage',
  'omp.composer.rate': 'rate',
  'omp.composer.effort': 'effort',
  'omp.composer.extras': 'extras',
  'omp.composer.chips': 'chips',
  'omp.composer.focus': 'crumb',
  'omp.composer.crumb': 'crumb',
  'omp.composer.exit': 'exit',
  'omp.composer.send': 'send',
  'omp.composer.mode': 'mode',
  'omp.composer.to': 'to',
  'omp.composer.context': 'context'
}

/** The composer part a node plays, if any. */
export function tspComposerPart(node: TspDocNode): string | undefined {
  const part = readString(node.props, 'composerPart')
  if (part && part in COMPOSER_PART_CLASS) {
    return part
  }
  const role = readString(node.props, 'role')
  return role ? OMP_ROLE_PART[role] : undefined
}

/** Classes for a composer part, appended last by the drawing kind; '' for anything else. */
export function tspComposerPartClass(node: TspDocNode): string {
  const part = tspComposerPart(node)
  return part ? COMPOSER_PART_CLASS[part] : ''
}
