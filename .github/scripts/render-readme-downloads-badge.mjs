import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import {
  isAgentStateRulesTag,
  isWslHostsPolicyTag
} from '../../config/scripts/release/versioning/release-tag-patterns.mjs'

const repository = process.env.GITHUB_REPOSITORY ?? 'stablyai/orca'
const token = process.env.GITHUB_TOKEN
const outputPath = process.env.DOWNLOADS_BADGE_PATH ?? 'docs/assets/readme-downloads.svg'

const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'orca-readme-downloads-badge',
  'X-GitHub-Api-Version': '2022-11-28'
}

if (token) {
  headers.Authorization = `Bearer ${token}`
}

// Requests share the repository's Actions quota. Leave time in the ten-minute job to publish.
const retryDeadline = Date.now() + 240_000
let lastQuery = 0

function retryDelay(response, body, attempt) {
  const retry = Number(response.headers.get('retry-after')) * 1000
  const exhausted = response.headers.get('x-ratelimit-remaining') === '0'
  const limited =
    response.status === 429 ||
    ((response.status === 403 || response.ok) &&
      (retry ||
        exhausted ||
        body?.errors?.some((error) => error.type === 'RATE_LIMITED') ||
        /rate limit/i.test(body?.message ?? body?.errors?.[0]?.message ?? '')))
  if (!limited) {
    return 0
  }
  const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000 - Date.now() + 1000
  return Math.max(retry || 0, exhausted && reset > 0 ? reset : 0, 60_000 * 2 ** attempt)
}

async function queryGitHub(query, variables) {
  for (let attempt = 0; ; attempt++) {
    const spacing = lastQuery + 1000 - Date.now()
    if (spacing > 0) {
      await delay(spacing)
    }
    lastQuery = Date.now()
    const response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables })
    })
    const body = await response.json().catch(() => null)
    if (response.ok && !body?.errors?.length && body?.data) {
      return body.data
    }
    const wait = retryDelay(response, body, attempt)
    if (!wait || Date.now() + wait > retryDeadline) {
      const message = response.ok
        ? `Incomplete GitHub response: ${body?.errors?.[0]?.message ?? 'missing data'}`
        : `GitHub API request failed: ${response.status} ${response.statusText}`
      throw new Error(
        `${message} (request ${response.headers.get('x-github-request-id')}, retry delay ${wait}ms)`
      )
    }
    console.warn(
      `GitHub rate limit (HTTP ${response.status}), retrying this page in ${Math.ceil(wait / 1000)}s`
    )
    await delay(wait)
  }
}

// Why rules and policy releases are excluded: running apps fetch them every few hours, so they
// count fetches, not installs.
function excludedRelease(release) {
  const tag = release.tag_name ?? ''
  return release.draft || isAgentStateRulesTag(tag) || isWslHostsPolicyTag(tag)
}

export function countReleaseDownloads(releases) {
  let total = 0
  for (const release of releases) {
    if (excludedRelease(release)) {
      continue
    }

    for (const asset of release.assets ?? []) {
      total += asset.download_count ?? 0
    }
  }
  return total
}

// GitHub's default release listing stops at 1,000. Explicit creation order gives stable cursors.
const releasesQuery = `
  query($owner: String!, $name: String!, $after: String) {
    repository(owner: $owner, name: $name) {
      releases(first: 20, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
        totalCount
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          tag_name: tagName
          draft: isDraft
          releaseAssets(first: 50) {
            nodes { download_count: downloadCount }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }
  }`

const assetsQuery = `
  query($id: ID!, $after: String!) {
    node(id: $id) {
      ... on Release {
        releaseAssets(first: 100, after: $after) {
          nodes { download_count: downloadCount }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`

function nextCursor({ hasNextPage, endCursor }, after) {
  if (hasNextPage && (!endCursor || endCursor === after)) {
    throw new Error('GitHub did not advance the page cursor')
  }
  return hasNextPage ? endCursor : null
}

async function getReleaseAssets({ id, releaseAssets }) {
  const assets = [...releaseAssets.nodes]
  let after = nextCursor(releaseAssets.pageInfo)
  while (after) {
    const { node } = await queryGitHub(assetsQuery, { id, after })
    assets.push(...node.releaseAssets.nodes)
    after = nextCursor(node.releaseAssets.pageInfo, after)
  }
  return assets
}

async function getTotalReleaseDownloads() {
  const [owner, name] = repository.split('/')
  const seen = new Set()
  let after = null
  let total = 0
  do {
    const data = await queryGitHub(releasesQuery, { owner, name, after })
    const { nodes, pageInfo, totalCount } = data.repository.releases
    const releases = []
    for (const release of nodes) {
      if (seen.has(release.id)) {
        throw new Error(`Duplicate release: ${release.tag_name}`)
      }
      seen.add(release.id)
      const assets =
        release.releaseAssets.pageInfo.hasNextPage && !excludedRelease(release)
          ? await getReleaseAssets(release)
          : release.releaseAssets.nodes
      releases.push({ ...release, assets })
    }
    total += countReleaseDownloads(releases)
    after = nextCursor(pageInfo, after)
    if (!after && seen.size !== totalCount) {
      throw new Error(`Read ${seen.size} of ${totalCount} releases`)
    }
  } while (after)
  return total
}

function formatDownloads(total) {
  if (total < 1000) {
    return String(total)
  }

  if (total < 1_000_000) {
    return `${Math.round(total / 1000)}k`
  }

  const rounded = total / 1_000_000
  return `${rounded >= 10 ? Math.round(rounded) : rounded.toFixed(1)}m`
}

function textWidth(label) {
  return Math.ceil(label.length * 7.1 + 10)
}

function escapeXml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function renderBadge(value) {
  const label = 'downloads'
  const leftWidth = textWidth(label)
  const rightWidth = textWidth(value)
  const width = leftWidth + rightWidth
  const labelX = leftWidth / 2
  const valueX = leftWidth + rightWidth / 2

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${escapeXml(label)}: ${escapeXml(value)}">
  <title>${escapeXml(label)}: ${escapeXml(value)}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r">
    <rect width="${width}" height="20" rx="3"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="20" fill="#555"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="#4c1"/>
    <rect width="${width}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
    <text x="${labelX}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(label)}</text>
    <text x="${labelX}" y="14">${escapeXml(label)}</text>
    <text x="${valueX}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(value)}</text>
    <text x="${valueX}" y="14">${escapeXml(value)}</text>
  </g>
</svg>
`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const total = await getTotalReleaseDownloads()
  const badge = renderBadge(formatDownloads(total))

  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, badge)
  console.log(`Rendered ${outputPath} from ${total} downloads.`)
}
