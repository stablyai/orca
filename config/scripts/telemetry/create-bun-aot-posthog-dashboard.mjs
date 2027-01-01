#!/usr/bin/env node
// Provision the "Bun AOT Runtime Rollout (Experimental -> 100%)" PostHog dashboard and its 5 insights.
// Usage:
//   POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 node config/scripts/telemetry/create-bun-aot-posthog-dashboard.mjs
import process from 'node:process'

const apiKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim()
const projectId = process.env.POSTHOG_PROJECT_ID?.trim()
const host = (process.env.POSTHOG_HOST?.trim() || 'https://us.posthog.com').replace(/\/+$/, '')

if (!apiKey || !projectId) {
  console.error(
    'Missing POSTHOG_PERSONAL_API_KEY or POSTHOG_PROJECT_ID. Example:\n' +
      '  POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 node config/scripts/telemetry/create-bun-aot-posthog-dashboard.mjs'
  )
  process.exit(1)
}

async function posthogRequest(path, body) {
  const res = await fetch(`${host}/api/projects/${projectId}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  })
  if (!res.ok) {
    throw new Error(`PostHog API ${path} failed (${String(res.status)}): ${await res.text()}`)
  }
  return res.json()
}

const dashboard = await posthogRequest('/dashboards/', {
  name: 'Bun AOT Runtime Rollout (Experimental -> 100%)',
  description:
    'Tracks adoption, download stall/escape-hatch rate, startup latency, RSS savings, and crash/fallback parity for experimentalBunAotRuntime.',
  pinned: true
})

const insights = [
  {
    name: '1. Bun AOT Opt-In & Activation Funnel (by Platform)',
    query: {
      kind: 'HogQLQuery',
      query: `
        SELECT
          properties.platform AS platform,
          properties.arch AS arch,
          countIf(properties.action = 'download_started') AS download_started,
          countIf(properties.action = 'download_succeeded') AS download_succeeded,
          countIf(properties.action = 'boot_active') AS boot_active,
          countIf(properties.action = 'boot_fallback') AS boot_fallback
        FROM events
        WHERE event = 'bun_aot_runtime_lifecycle'
          AND timestamp >= now() - INTERVAL 14 DAY
        GROUP BY platform, arch
        ORDER BY boot_active DESC
      `.trim()
    }
  },
  {
    name: '2. Download Reliability, Stalls & Escape-Hatch Cancellations',
    query: {
      kind: 'HogQLQuery',
      query: `
        SELECT
          toStartOfDay(timestamp) AS day,
          countIf(properties.action = 'download_succeeded') AS succeeded,
          countIf(properties.action = 'download_stalled') AS stalled,
          countIf(properties.action = 'download_cancelled') AS cancelled_escape_hatch,
          countIf(properties.action = 'download_failed') AS failed
        FROM events
        WHERE event = 'bun_aot_runtime_lifecycle'
          AND timestamp >= now() - INTERVAL 14 DAY
        GROUP BY day
        ORDER BY day ASC
      `.trim()
    }
  },
  {
    name: '3. Helper Startup Latency p50 / p95 (bun_aot vs electron_node)',
    query: {
      kind: 'HogQLQuery',
      query: `
        SELECT
          properties.child_role AS child_role,
          properties.runtime_mode AS runtime_mode,
          round(quantile(0.50)(toFloat(properties.ready_ms)), 1) AS p50_ms,
          round(quantile(0.95)(toFloat(properties.ready_ms)), 1) AS p95_ms,
          count() AS samples
        FROM events
        WHERE event = 'bun_aot_runtime_health'
          AND properties.ready_ms IS NOT NULL
          AND timestamp >= now() - INTERVAL 14 DAY
        GROUP BY child_role, runtime_mode
        ORDER BY child_role, runtime_mode
      `.trim()
    }
  },
  {
    name: '4. Helper Resident Memory p50 / p95 RSS MB (bun_aot vs electron_node)',
    query: {
      kind: 'HogQLQuery',
      query: `
        SELECT
          properties.child_role AS child_role,
          properties.runtime_mode AS runtime_mode,
          round(quantile(0.50)(toFloat(properties.rss_mb)), 1) AS p50_rss_mb,
          round(quantile(0.95)(toFloat(properties.rss_mb)), 1) AS p95_rss_mb,
          count() AS samples
        FROM events
        WHERE event = 'bun_aot_runtime_health'
          AND properties.rss_mb IS NOT NULL
          AND timestamp >= now() - INTERVAL 14 DAY
        GROUP BY child_role, runtime_mode
        ORDER BY child_role, runtime_mode
      `.trim()
    }
  },
  {
    name: '5. Adoption Denominator & Crash/Fallback Parity (app_opened)',
    query: {
      kind: 'HogQLQuery',
      query: `
        SELECT
          toStartOfDay(timestamp) AS day,
          countIf(event = 'app_opened' AND properties.bun_aot_runtime_enabled = true) AS aot_sessions,
          countIf(event = 'app_opened' AND (properties.bun_aot_runtime_enabled = false OR properties.bun_aot_runtime_enabled IS NULL)) AS std_sessions,
          countIf(event = 'bun_aot_runtime_lifecycle' AND properties.action = 'boot_fallback') AS aot_boot_fallbacks,
          countIf(event = 'daemon_start_failed') AS daemon_start_failures
        FROM events
        WHERE event IN ('app_opened', 'bun_aot_runtime_lifecycle', 'daemon_start_failed')
          AND timestamp >= now() - INTERVAL 14 DAY
        GROUP BY day
        ORDER BY day ASC
      `.trim()
    }
  }
]

for (const insight of insights) {
  const created = await posthogRequest('/insights/', {
    name: insight.name,
    dashboards: [dashboard.id],
    query: insight.query
  })
  console.log(`Created insight #${String(created.id)}: ${insight.name}`)
}

console.log(`\nDashboard ready: ${host}/project/${projectId}/dashboard/${String(dashboard.id)}`)
