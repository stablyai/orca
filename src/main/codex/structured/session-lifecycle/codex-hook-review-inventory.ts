import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import * as z from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const Hook = lazyZodSchema(() =>
  z.object({
    key: z.string().min(1),
    sourcePath: z.string().min(1),
    source: z.string(),
    pluginId: z.string().nullish(),
    eventName: z.string(),
    environmentId: z.string().nullish(),
    handlerType: z.string(),
    command: z.string().optional(),
    server: z.string().optional(),
    tool: z.string().optional(),
    matcher: z.string().nullish(),
    async: z.boolean().optional(),
    timeoutSec: z.number(),
    additionalContextLimit: z.number().nullish(),
    enabled: z.boolean(),
    isManaged: z.boolean(),
    trustStatus: z.string(),
    currentHash: z.string().min(1)
  })
)
export type Hook = z.infer<typeof Hook>
const Inventory = lazyZodSchema(() =>
  z.object({
    data: z.tuple([
      z.object({ cwd: z.string().min(1), errors: z.array(z.unknown()), hooks: z.array(Hook) })
    ])
  })
)

export const SavedTrust = lazyZodSchema(() =>
  z.object({
    config: z.object({
      hooks: z.object({
        state: z.record(
          z.string(),
          z.object({
            trusted_hash: z.string().optional(),
            trusted_content_hash: z.string().optional()
          })
        )
      })
    })
  })
)
export type SavedTrust = z.infer<typeof SavedTrust>['config']['hooks']['state']

type HookInventory = z.infer<typeof Inventory>['data'][0]

export function pluginFingerprint(hash: string): [string, string] | null {
  // Codex writes declaration and content fingerprints separately in hooks.state.
  const match = /^(sha256:[a-f0-9]{64})\/(sha256:[a-f0-9]{64})$/.exec(hash)
  return match ? [match[1], match[2]] : null
}

function declarationHash(hook: Hook): string {
  return (
    (hook.source === 'plugin' ? pluginFingerprint(hook.currentHash)?.[0] : null) ?? hook.currentHash
  )
}

export function sameDeclaration(before: Hook, after: Hook): boolean {
  return (
    before.key === after.key &&
    before.source === after.source &&
    before.sourcePath === after.sourcePath &&
    before.pluginId === after.pluginId &&
    before.environmentId === after.environmentId &&
    before.eventName === after.eventName &&
    before.handlerType === after.handlerType &&
    before.command === after.command &&
    before.server === after.server &&
    before.tool === after.tool &&
    before.matcher === after.matcher &&
    before.timeoutSec === after.timeoutSec &&
    before.async === after.async &&
    before.additionalContextLimit === after.additionalContextLimit &&
    before.enabled === after.enabled &&
    before.isManaged === after.isManaged
  )
}

async function readInventory(
  request: CodexAppServerConnection['request'],
  params: { threadId: string } | { cwds: string[] }
): Promise<HookInventory | null> {
  const parsed = Inventory.safeParse(await request('hooks/list', params))
  if (!parsed.success || parsed.data.data[0].errors.length) {
    return null
  }
  return parsed.data.data[0]
}

function uniqueHooks(hooks: Hook[]): Map<string, Hook> {
  const unique = new Map<string, Hook>()
  const ambiguous = new Set<string>()
  for (const hook of hooks) {
    if (unique.has(hook.key)) {
      ambiguous.add(hook.key)
    }
    unique.set(hook.key, hook)
  }
  for (const key of ambiguous) {
    unique.delete(key)
  }
  return unique
}

export function needsHookReview(hook: Hook): boolean {
  return (
    hook.enabled &&
    !hook.isManaged &&
    (hook.trustStatus === 'modified' || hook.trustStatus === 'untrusted')
  )
}

export async function readChatHooks(
  request: CodexAppServerConnection['request'],
  threadId: string
): Promise<{ cwd: string; hooks: Map<string, Hook>; incomplete: boolean } | null> {
  const loaded = await readInventory(request, { threadId })
  if (!loaded) {
    return null
  }
  // The loaded thread has declarations, but the cwd inventory recomputes plugin content hashes.
  const fresh = await readInventory(request, { cwds: [loaded.cwd] })
  if (!fresh || fresh.cwd !== loaded.cwd) {
    return null
  }
  const hooks = uniqueHooks(fresh.hooks)
  const declarations = uniqueHooks(loaded.hooks)
  for (const [key, hook] of hooks) {
    const declaration = declarations.get(key)
    if (
      !declaration ||
      !sameDeclaration(declaration, hook) ||
      declarationHash(declaration) !== declarationHash(hook)
    ) {
      hooks.delete(key)
    }
  }
  const incomplete = [fresh.hooks, loaded.hooks].some((inventory) =>
    inventory.some((hook) => needsHookReview(hook) && !hooks.has(hook.key))
  )
  return { cwd: loaded.cwd, hooks, incomplete }
}
