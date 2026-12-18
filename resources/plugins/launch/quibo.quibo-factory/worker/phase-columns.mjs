const DEFAULT_ALIASES = {
  queued: ['queued', 'new', 'backlog', 'todo', 'ready'],
  spec: ['spec', 'planning', 'plan', 'design'],
  'in-progress': ['in-progress', 'implementing', 'implementation', 'building', 'doing', 'working'],
  review: ['review', 'in-review', 'qa'],
  done: ['done', 'merged', 'closed', 'shipped', 'complete', 'completed']
}

export const COLUMN_IDS = Object.keys(DEFAULT_ALIASES)

/** @param {string} value */
const normalize = (value) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')

/**
 * @param {string} overrides One `phase=column` per line; wins over the default aliases.
 * @returns {(phase: string | null) => string | null} null when no column claims the phase.
 */
export function createPhaseMapper(overrides = '') {
  const columns = new Map(
    Object.entries(DEFAULT_ALIASES).flatMap(([column, phases]) =>
      phases.map((phase) => [phase, column])
    )
  )
  for (const line of overrides.split('\n')) {
    const [phase, column] = line.split('=').map(normalize)
    if (phase && COLUMN_IDS.includes(column)) {
      columns.set(phase, column)
    }
  }
  return (phase) => columns.get(normalize(phase ?? '')) ?? null
}
