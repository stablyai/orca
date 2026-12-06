import path from 'node:path'
import type {
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemoryProviderConfig,
  AiMemorySearchResult,
  AiMemoryWritePageInput
} from '../../../shared/ai-memory/ai-memory-types'
import {
  akitaHttpRequest,
  encodePagePath,
  isRecord,
  readBoolean,
  readNumber,
  readString
} from './akita-ai-memory-http'

export function inferKindFromPath(pagePath: string): string {
  const normalized = pagePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const firstSlash = normalized.indexOf('/')
  return firstSlash === -1 ? 'root' : normalized.slice(0, firstSlash)
}

export function inferTitleFromPath(pagePath: string): string {
  const base = path.posix.basename(pagePath, '.md')
  return base.replace(/[-_]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())
}

export function extractArray(data: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(data)) {
    return data
  }
  if (isRecord(data)) {
    for (const key of keys) {
      if (Array.isArray(data[key])) {
        return data[key]
      }
    }
  }
  return []
}

export async function listAkitaPages(
  config: AiMemoryProviderConfig,
  workspace: string,
  project: string
): Promise<AiMemoryPageSummary[]> {
  const endpoint = `/api/v1/workspaces/${encodeURIComponent(workspace)}/projects/${encodeURIComponent(project)}/pages`
  const res = await akitaHttpRequest(config, endpoint)
  if (!res.ok) {
    throw new Error(`Failed to list pages: ${res.error}`)
  }
  const items = extractArray(res.data, 'pages', 'items')
  const pages: AiMemoryPageSummary[] = []
  for (const item of items) {
    if (!isRecord(item)) {
      continue
    }
    const pagePath = readString(item, 'path', 'page_path', 'slug')
    if (!pagePath) {
      continue
    }
    const rawTags = Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === 'string')
      : undefined
    pages.push({
      path: pagePath,
      title: readString(item, 'title') ?? inferTitleFromPath(pagePath),
      kind: readString(item, 'kind', 'category') ?? inferKindFromPath(pagePath),
      tier: readString(item, 'tier'),
      pinned: readBoolean(item, 'pinned'),
      updatedAt: readString(item, 'updated_at', 'updatedAt', 'modified_at'),
      abstract: readString(item, 'abstract', 'summary', 'description'),
      tags: rawTags,
      sizeBytes: readNumber(item, 'size_bytes', 'sizeBytes')
    })
  }
  return pages.sort((a, b) => a.path.localeCompare(b.path))
}

export async function readAkitaPage(
  config: AiMemoryProviderConfig,
  workspace: string,
  project: string,
  pagePath: string
): Promise<AiMemoryPageDetail> {
  const endpoint = `/api/v1/workspaces/${encodeURIComponent(workspace)}/projects/${encodeURIComponent(project)}/pages/${encodePagePath(pagePath)}`
  const res = await akitaHttpRequest(config, endpoint)
  if (!res.ok) {
    throw new Error(`Failed to read page: ${res.error}`)
  }
  if (typeof res.data === 'string') {
    return {
      path: pagePath,
      title: inferTitleFromPath(pagePath),
      kind: inferKindFromPath(pagePath),
      content: res.data,
      rawMarkdown: res.data
    }
  }
  const record = isRecord(res.data) ? res.data : {}
  const content =
    readString(record, 'body_markdown', 'content', 'body', 'markdown', 'raw_markdown') ?? ''
  const linkCandidates = [
    ...(Array.isArray(record.related) ? record.related : []),
    ...(Array.isArray(record.links) ? record.links : []),
    ...(Array.isArray(record.backlinks) ? record.backlinks : [])
  ]
  const relatedSet = new Set<string>()
  for (const item of linkCandidates) {
    const resolved =
      typeof item === 'string'
        ? item
        : isRecord(item)
          ? readString(item, 'path', 'target_path', 'source_path')
          : undefined
    if (resolved) {
      relatedSet.add(resolved)
    }
  }
  const related = relatedSet.size > 0 ? Array.from(relatedSet) : undefined
  return {
    path: readString(record, 'path') ?? pagePath,
    title: readString(record, 'title') ?? inferTitleFromPath(pagePath),
    kind: readString(record, 'kind', 'category') ?? inferKindFromPath(pagePath),
    content,
    rawMarkdown: readString(record, 'body_markdown', 'raw_markdown', 'rawMarkdown') ?? content,
    updatedAt: readString(record, 'updated_at', 'updatedAt'),
    pinned: readBoolean(record, 'pinned'),
    relatedPaths: related
  }
}

export async function writeAkitaPage(
  config: AiMemoryProviderConfig,
  input: AiMemoryWritePageInput
): Promise<AiMemoryPageDetail> {
  const res = await akitaHttpRequest(config, '/admin/write-page', {
    method: 'POST',
    body: {
      workspace: input.workspace,
      project: input.project,
      path: input.path,
      title: input.title,
      kind: input.kind,
      content: input.content,
      pinned: input.pinned
    }
  })
  if (!res.ok) {
    throw new Error(`Failed to save page: ${res.error}`)
  }
  return {
    path: input.path,
    title: input.title,
    kind: input.kind ?? inferKindFromPath(input.path),
    content: input.content,
    rawMarkdown: input.content,
    pinned: input.pinned,
    updatedAt: new Date().toISOString()
  }
}

export async function deleteAkitaPage(
  config: AiMemoryProviderConfig,
  workspace: string,
  project: string,
  pagePath: string
): Promise<void> {
  const res = await akitaHttpRequest(config, '/admin/delete-page', {
    method: 'POST',
    body: { workspace, project, path: pagePath }
  })
  if (!res.ok) {
    throw new Error(`Failed to delete page: ${res.error}`)
  }
}

export async function searchAkitaPages(
  config: AiMemoryProviderConfig,
  workspace: string,
  project: string,
  query: string,
  limit = 25
): Promise<AiMemorySearchResult[]> {
  const params = new URLSearchParams({ q: query, workspace, project, limit: String(limit) })
  const res = await akitaHttpRequest(config, `/api/v1/search?${params.toString()}`)
  if (!res.ok) {
    throw new Error(`Search failed: ${res.error}`)
  }
  const hits = extractArray(res.data, 'results', 'hits', 'items')
  const results: AiMemorySearchResult[] = []
  for (const hit of hits) {
    if (!isRecord(hit)) {
      continue
    }
    const pagePath = readString(hit, 'path', 'page_path')
    if (!pagePath) {
      continue
    }
    results.push({
      path: pagePath,
      title: readString(hit, 'title') ?? inferTitleFromPath(pagePath),
      kind: readString(hit, 'kind', 'category') ?? inferKindFromPath(pagePath),
      snippet: readString(hit, 'snippet', 'excerpt', 'abstract') ?? '',
      score: readNumber(hit, 'score', 'relevance', 'rank') ?? 0,
      workspace: readString(hit, 'workspace') ?? workspace,
      project: readString(hit, 'project') ?? project
    })
  }
  return results
}
