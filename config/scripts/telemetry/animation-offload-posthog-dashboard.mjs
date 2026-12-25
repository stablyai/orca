#!/usr/bin/env node
// Creates or updates the "Low-power animations rollout" PostHog dashboard through the `hog` CLI.
// Usage: node config/scripts/telemetry/animation-offload-posthog-dashboard.mjs [--check]
// How to read it: docs/telemetry/animation-offload-rollout.md
import { execFileSync } from 'node:child_process'
import process from 'node:process'

const DASHBOARD_NAME = 'Low-power animations rollout'
const TAG = 'animation-offload'

const TOTAL_CPU =
  'toFloat(properties.main_cpu_pct) + toFloat(properties.renderer_cpu_pct) + toFloat(properties.gpu_cpu_pct)'

const TILES = [
  {
    name: 'CPU of the same installs, off and on',
    description:
      'Percent of one core. Only installs with half-hour rows for both, so it is a fair comparison.',
    size: [12, 5],
    query: `
SELECT platform,
  count() AS installs,
  round(median(off_cpu), 2) AS off_p50,
  round(median(on_cpu), 2) AS on_p50,
  round(median(on_cpu - off_cpu), 2) AS change_p50,
  round(100 * countIf(on_cpu < off_cpu) / count(), 1) AS improved_pct,
  round(quantile(0.9)(on_cpu - off_cpu), 2) AS worst_tenth_change
FROM (
  SELECT distinct_id, properties.platform AS platform,
    medianIf(${TOTAL_CPU}, properties.animation_offload = 'off') AS off_cpu,
    medianIf(${TOTAL_CPU}, properties.animation_offload = 'active') AS on_cpu,
    countIf(properties.animation_offload = 'off') AS off_rows,
    countIf(properties.animation_offload = 'active') AS on_rows
  FROM events
  WHERE event = 'app_cpu_usage' AND toFloat(properties.window_minutes) >= 10 AND {filters}
  GROUP BY distinct_id, platform
  HAVING off_rows > 0 AND on_rows > 0
)
GROUP BY platform
ORDER BY installs DESC
LIMIT 10`
  },
  {
    name: 'CPU by process',
    description:
      'Medians of all half-hour rows. People who opt in differ from the rest, so prefer the tile above.',
    size: [12, 5],
    query: `
SELECT properties.platform AS platform, properties.animation_offload AS state, properties.sample_group AS sample_group,
  uniq(distinct_id) AS installs,
  round(quantile(0.5)(toFloat(properties.main_cpu_pct)), 2) AS main_p50,
  round(quantile(0.5)(toFloat(properties.renderer_cpu_pct)), 2) AS renderer_p50,
  round(quantile(0.5)(toFloat(properties.gpu_cpu_pct)), 2) AS gpu_p50,
  round(quantile(0.5)(${TOTAL_CPU}), 2) AS total_p50,
  round(quantile(0.9)(${TOTAL_CPU}), 2) AS total_p90
FROM events
WHERE event = 'app_cpu_usage' AND properties.trigger = 'half_hour' AND {filters}
GROUP BY platform, state, sample_group
ORDER BY platform, state, sample_group
LIMIT 50`
  },
  {
    name: 'GPU process crashes per 1,000 launches',
    description:
      'At most one crash per launch counts. Compare active with off on the same platform.',
    size: [12, 5],
    query: `
SELECT properties.platform AS platform, properties.animation_offload AS state,
  countIf(event = 'app_opened') AS launches,
  countIf(event = 'gpu_process_crashed') AS crashes,
  round(1000 * crashes / nullIf(launches, 0), 2) AS crashes_per_1000,
  topKIf(3)(properties.reason, event = 'gpu_process_crashed') AS reasons
FROM events
WHERE event IN ('app_opened', 'gpu_process_crashed') AND properties.animation_offload IS NOT NULL AND {filters}
GROUP BY platform, state
ORDER BY platform, state
LIMIT 50`
  },
  {
    name: 'Installs by state',
    description:
      'Distinct installs that launched in each state per day. Paused means it was held back after GPU crashes.',
    size: [6, 5],
    chart: 'ActionsLineGraph',
    query: `
SELECT toStartOfDay(timestamp) AS day,
  uniqIf(distinct_id, properties.animation_offload = 'active') AS active,
  uniqIf(distinct_id, properties.animation_offload = 'paused') AS paused
FROM events
WHERE event = 'app_opened' AND properties.animation_offload IS NOT NULL AND {filters}
GROUP BY day
ORDER BY day
LIMIT 400`
  },
  {
    name: 'People who turned it off again',
    description:
      'Of the installs that ever launched with it, those whose latest launch was without.',
    size: [6, 5],
    query: `
SELECT platform,
  count() AS tried,
  countIf(latest = 'active') AS still_on,
  countIf(latest = 'off') AS turned_off,
  countIf(latest = 'paused') AS paused_by_crashes,
  round(100 * turned_off / tried, 1) AS turned_off_pct
FROM (
  SELECT distinct_id, properties.platform AS platform,
    argMax(properties.animation_offload, timestamp) AS latest,
    countIf(properties.animation_offload = 'active') AS active_launches
  FROM events
  WHERE event = 'app_opened' AND properties.animation_offload IS NOT NULL AND {filters}
  GROUP BY distinct_id, platform
  HAVING active_launches > 0
)
GROUP BY platform
ORDER BY tried DESC
LIMIT 10`
  }
]

function hog(...args) {
  const output = execFileSync('hog', ['--output', 'json', ...args], { encoding: 'utf8' })
  return JSON.parse(output)
}
const call = (tool, input) => hog('api', 'call', tool, JSON.stringify(input))

function insightQuery({ query, chart = 'ActionsTable' }) {
  return {
    kind: 'DataVisualizationNode',
    display: chart,
    source: {
      kind: 'HogQLQuery',
      query: query.trim(),
      filters: { dateRange: { date_from: '-14d' } }
    }
  }
}

if (process.argv.includes('--check')) {
  for (const { name, query } of TILES) {
    const runnable = query.replaceAll('{filters}', 'timestamp >= now() - INTERVAL 14 DAY').trim()
    const { rows } = hog('query', 'run', runnable)
    console.log(`${name}: ${rows.length} rows`)
  }
  process.exit(0)
}

const findDashboard = () =>
  call('dashboards-get-all', { search: DASHBOARD_NAME }).results.find(
    ({ name }) => name === DASHBOARD_NAME
  )
if (!findDashboard()) {
  call('dashboard-create', {
    name: DASHBOARD_NAME,
    description:
      "Whether Orca's experimental low-power animations save CPU without causing GPU crashes.",
    tags: [TAG]
  })
}
const dashboard = findDashboard()

function tilesByName() {
  // `hog` returns this one as JSON within a note for agents.
  const { content } = call('dashboard-get', { id: dashboard.id })
  const { tiles } = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1))
  return new Map(tiles.filter(({ insight }) => insight).map((tile) => [tile.insight.name, tile]))
}

const known = tilesByName()
for (const tile of TILES) {
  const fields = {
    name: tile.name,
    description: tile.description,
    query: insightQuery(tile),
    tags: [TAG]
  }
  const insight = known.get(tile.name)?.insight
  if (insight) {
    call('insight-update', { id: insight.id, ...fields })
  } else {
    call('insight-create', { ...fields, dashboards: [dashboard.id] })
  }
  console.log(`${insight ? 'Updated' : 'Created'}: ${tile.name}`)
}

const created = tilesByName()
let x = 0
let y = 0
const tiles = TILES.map(({ name, size: [w, h] }) => {
  const layouts = { sm: { x, y, w, h } }
  x += w
  if (x >= 12) {
    x = 0
    y += h
  }
  return { id: created.get(name).id, layouts, show_description: true }
})
call('dashboard-update', { id: dashboard.id, tiles })
console.log(dashboard._posthogUrl)
