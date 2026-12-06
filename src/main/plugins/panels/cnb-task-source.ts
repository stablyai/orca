import { z } from 'zod'
import { CNB_TASK_PLUGIN_KEY, type CnbIssuePage } from '../../../shared/work-items/cnb-issue-page'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { PluginService } from '../plugin-service'

import {
  cnbSections,
  cnbActions,
  type CnbTaskResult
} from '../../../shared/work-items/cnb-native-tasks'

const config = lazyZodSchema(() =>
  z.object({
    repo: z.string().max(500),
    nativeVersion: z.number().optional(),
    protected: z.boolean().optional(),
    hasToken: z.boolean().optional()
  })
)
const issuePage = lazyZodSchema(() =>
  z.object({
    more: z.boolean(),
    issues: z
      .array(
        z.object({
          number: z.string().regex(/^[1-9]\d{0,19}$/),
          title: z.string().max(255),
          state: z.enum(['open', 'closed'])
        })
      )
      .max(20)
  })
)

export function projectCnbIssuePage(repo: string, data: unknown): CnbIssuePage {
  const parts = repo.split('/')
  if (
    parts.length < 2 ||
    parts.some((part) => !/^[\p{L}\p{N}_.-]+$/u.test(part) || ['.', '..', '-'].includes(part))
  ) {
    throw new Error('Invalid CNB repository')
  }
  const path = parts.map(encodeURIComponent).join('/')
  const { issues, more } = issuePage.parse(data)
  return {
    repo,
    more,
    issues: issues.map((issue) => ({
      ...issue,
      url: `https://cnb.cool/${path}/-/issues/${issue.number}`
    }))
  }
}

export async function readCnbIssuePage(
  service: PluginService,
  page: unknown
): Promise<CnbIssuePage> {
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) {
    throw new Error('Invalid CNB page')
  }
  const request = (name: string, input: unknown) => requestPlugin(service, name, input)
  const { repo } = config.parse(await request('config', null))
  if (!repo) {
    throw new Error('Select a repository in the CNB Tasks plugin.')
  }
  return projectCnbIssuePage(repo, await request('issues', { repo, page, filter: 'open' }))
}

async function requestPlugin(service: PluginService, name: string, input: unknown) {
  await service.whenReady()
  const signal = AbortSignal.timeout(25_000)

  const reply = await service.panelBridge.request({
    pluginKey: CNB_TASK_PLUGIN_KEY,
    caller: { id: 'native-tasks', surface: 'panel', contributionId: 'cnb-tasks' },
    name,
    input,
    signal
  })
  if (!reply || typeof reply !== 'object' || Array.isArray(reply) || reply.ok !== true) {
    throw new Error(
      typeof reply === 'object' &&
        reply !== null &&
        !Array.isArray(reply) &&
        typeof reply.message === 'string'
        ? reply.message.slice(0, 400)
        : 'CNB task source unavailable'
    )
  }
  return reply.value
}
const requestSchema = lazyZodSchema(() =>
  z
    .object({
      mode: z.enum([
        'config',
        'configure',
        'scopes',
        'read',
        'preview',
        'confirm',
        'releasePending'
      ]),
      repo: z.string().max(500).optional(),
      kind: z.enum(['issues', 'pulls']).optional(),
      number: z
        .string()
        .regex(/^[1-9]\d{0,19}$/)
        .optional(),
      reviewId: z
        .string()
        .regex(/^[1-9]\d{0,19}$/)
        .optional(),
      section: z.enum(cnbSections).optional(),
      state: z.enum(['all', 'open', 'closed']).optional(),
      page: z.number().int().positive().optional(),
      search: z.string().max(500).optional(),
      action: z.enum(cnbActions).optional(),
      fields: z.record(z.string().max(30), z.string().max(64000)).optional(),
      stamp: z.string().max(64).optional(),
      requestId: z.string().uuid().optional(),
      pendingId: z.union([z.literal('legacy'), z.string().uuid()]).optional()
    })
    .strict()
)
const nativeResult = lazyZodSchema(() => {
  const field = z.string().optional()
  return z.object({
    rows: z
      .array(
        z.object({
          number: z.string().regex(/^[1-9]\d{0,19}$/),
          title: z.string(),
          state: z.string(),
          body: field,
          author: field,
          updated: field,
          labels: field,
          assignees: field,
          head: field,
          base: field,
          sha: field,
          merge: field,
          reviewers: field
        })
      )
      .max(20)
      .optional(),
    checkSummary: z.object({ state: z.string(), sha: z.string() }).optional(),
    entries: z
      .array(
        z.object({
          id: field,
          path: field,
          title: z.string(),
          body: z.string(),
          state: field,
          duration: field,
          logUrl: field
        })
      )
      .optional(),
    more: z.boolean().optional(),
    pendingId: field,
    message: field,
    preview: field,
    stamp: field,
    scopes: z.array(z.string()).optional()
  })
})
export async function cnbNativeTasks(
  service: PluginService,
  input: unknown
): Promise<CnbTaskResult> {
  const q = requestSchema.parse(input)
  if (q.mode === 'configure') {
    const repo = await requestPlugin(service, 'configure', { repo: q.repo })
    return { repo: z.string().parse(repo) }
  }
  const cfg = config.parse(await requestPlugin(service, 'config', null))
  if (q.mode === 'config') {
    if (cfg.protected === undefined || cfg.hasToken === undefined) {
      const protectedStore = await hasCnbKeyring(service)
      if (!protectedStore) {
        return { ...cfg, protected: false, hasToken: false }
      }
      const secret = await service.executeHostCall(
        CNB_TASK_PLUGIN_KEY,
        'secrets.get',
        { key: 'token' },
        'worker'
      )
      if (!secret.ok) {
        throw new Error('Could not read CNB credential status')
      }
      return {
        ...cfg,
        protected: true,
        hasToken: !!z.object({ value: z.string().nullable() }).parse(secret.value).value
      }
    }
    return cfg
  }
  if (!cfg.repo || cfg.repo !== q.repo) {
    throw new Error('CNB repository changed. Refresh the list.')
  }
  if (!cfg.nativeVersion) {
    if (q.mode === 'read' && q.kind === 'issues' && q.section === 'list' && !q.search?.trim()) {
      const data = issuePage.parse(
        await requestPlugin(service, 'issues', {
          repo: q.repo,
          page: q.page ?? 1,
          filter: q.state ?? 'open'
        })
      )
      return { rows: data.issues, more: data.more }
    }
    throw new Error('Install CNB Tasks 0.2.0 to use native details, search, and pull requests.')
  }
  const nativeQuery =
    q.mode === 'read' && q.section === 'list'
      ? { ...q, page: q.page ?? 1, state: q.state ?? 'open' }
      : q
  return nativeResult.parse(await requestPlugin(service, 'nativeTasks', nativeQuery))
}

async function hasCnbKeyring(service: PluginService): Promise<boolean> {
  const protection = await service.executeHostCall(
    CNB_TASK_PLUGIN_KEY,
    'secrets.protection',
    {},
    'panel'
  )
  return (
    protection.ok &&
    z.object({ status: z.literal('os-keyring') }).safeParse(protection.value).success
  )
}

export async function updateCnbToken(service: PluginService, input: unknown): Promise<void> {
  const token = z
    .string()
    .trim()
    .min(1)
    .max(64 * 1024)
    .nullable()
    .parse(input)
  await service.whenReady()
  if (!(await hasCnbKeyring(service))) {
    throw new Error('OS keyring unavailable')
  }
  const outcome =
    token === null
      ? await service.executeHostCall(
          CNB_TASK_PLUGIN_KEY,
          'secrets.delete',
          { key: 'token' },
          'panel'
        )
      : await service.executeHostCall(
          CNB_TASK_PLUGIN_KEY,
          'secrets.set',
          { key: 'token', value: token },
          'panel'
        )
  if (!outcome.ok) {
    throw new Error('CNB credential update failed')
  }
}
