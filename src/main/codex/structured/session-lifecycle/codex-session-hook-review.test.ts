import { describe, expect, it } from 'vitest'
import { createCodexHookReview } from './codex-session-hook-review'

const declarationHash = `sha256:${'a'.repeat(64)}`
const originalContent = `sha256:${'b'.repeat(64)}`
const changedContent = `sha256:${'c'.repeat(64)}`

const definition = {
  key: 'post-tool-use:0:/demo/hooks.json',
  source: 'plugin',
  sourcePath: '/demo/hooks.json',
  pluginId: 'demo@local',
  eventName: 'postToolUse',
  handlerType: 'command',
  command: 'node demo.mjs',
  matcher: 'Bash',
  timeoutSec: 3,
  enabled: true,
  isManaged: false
}

function rig() {
  const trusted = new Map([['unrelated', 'unchanged']])
  const secondAccount = new Map([['unrelated-other-account', 'unchanged']])
  let hash = `${declarationHash}/${originalContent}`
  let currentDeclaration = declarationHash
  let command = definition.command
  let managed = false
  let userHook = false
  let missingFingerprint = false
  let omitBaseline = false
  let accountChange: (() => void) | undefined
  let failReadBack = false
  let written = false
  const requestFor =
    (trustStore: Map<string, string>) =>
    async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method === 'config/batchWrite') {
        expect(params).toEqual({
          edits: [
            {
              keyPath: 'hooks.state',
              mergeStrategy: 'upsert',
              value: { [definition.key]: { trusted_hash: hash, orca_account_only: true } }
            }
          ],
          reloadUserConfig: true
        })
        trustStore.set(definition.key, hash)
        written = true
        return {}
      }
      if (method === 'config/read') {
        if (omitBaseline) {
          return {}
        }
        const [declaration, content] = trustStore.get(definition.key)?.split('/') ?? []
        return {
          config: {
            hooks: {
              state: {
                [definition.key]: {
                  trusted_hash: declaration,
                  trusted_content_hash: content
                }
              }
            }
          }
        }
      }
      expect(method).toBe('hooks/list')
      if (failReadBack && written) {
        throw new Error('connection lost')
      }
      expect(params).toEqual(params?.threadId ? { threadId: 'thread' } : { cwds: ['/work'] })
      if (params?.cwds) {
        accountChange?.()
      }
      const previous = trustStore.get(definition.key)
      const hook = {
        ...definition,
        command,
        isManaged: managed,
        ...(userHook ? { source: 'user', pluginId: null } : {}),
        currentHash: params?.threadId || userHook || missingFingerprint ? currentDeclaration : hash,
        trustStatus: previous === hash ? 'trusted' : previous ? 'modified' : 'untrusted'
      }
      return { data: [{ cwd: '/work', errors: [], hooks: [hook] }] }
    }
  const session = (generation: string) => ({
    threadId: 'thread',
    codexHome: `/account/${generation}`,
    account: 'managed' as const,
    connection: {
      request: requestFor(generation === 'first' ? trusted : secondAccount),
      closed: false
    },
    acquisitionGeneration: generation,
    ended: false
  })
  const sessions = new Map([['chat', session('first')]])
  let review = createCodexHookReview(sessions)
  const list = async () => {
    const result = await review('chat', { action: 'list' })
    if (result.status !== 'review') {
      throw new Error(result.status)
    }
    return result
  }
  const trust = (reviewId: string) =>
    review('chat', { action: 'trust', reviewId, hookKey: definition.key })
  return {
    trusted,
    secondAccount,
    list,
    trust,
    changeContent: () => {
      hash = `${declarationHash}/${changedContent}`
    },
    changeDefinition: () => {
      currentDeclaration = `sha256:${'d'.repeat(64)}`
      hash = `${currentDeclaration}/${changedContent}`
      command = 'node changed.mjs'
    },
    markManaged: () => {
      managed = true
    },
    omitPluginFingerprint: () => {
      missingFingerprint = true
    },
    mirrorUserHook: () => {
      userHook = true
    },
    forgetBaseline: () => {
      omitBaseline = true
    },
    restart: () => {
      review = createCodexHookReview(sessions)
    },
    loseReadBack: () => {
      failReadBack = true
    },
    switchAccountDuringReview: () => {
      accountChange = () => sessions.set('chat', session('second'))
    }
  }
}

describe('Codex hook review', () => {
  it('trusts the full reviewed hash and asks again if only the plugin content changes', async () => {
    const { list, trust, trusted, changeContent, restart } = rig()
    const first = await list()
    expect(first.hooks[0]).toMatchObject({ invocation: 'node demo.mjs', trustStatus: 'untrusted' })
    expect(await trust(first.reviewId)).toEqual({ status: 'trusted' })
    expect(trusted).toEqual(
      new Map([
        ['unrelated', 'unchanged'],
        [definition.key, `${declarationHash}/${originalContent}`]
      ])
    )
    expect((await list()).hooks).toEqual([])
    restart()
    changeContent()
    const changed = await list()
    expect(changed.hooks[0]).toMatchObject({ trustStatus: 'modified', changes: ['pluginContent'] })
  })

  it('refuses a stale review, managed hook, or a switch to another acquisition before the write', async () => {
    const changed = rig()
    const beforeChange = await changed.list()
    changed.changeContent()
    expect(await changed.trust(beforeChange.reviewId)).toEqual({ status: 'stale' })
    expect(changed.trusted.has(definition.key)).toBe(false)

    const managed = rig()
    const beforeManaged = await managed.list()
    managed.markManaged()
    expect(await managed.trust(beforeManaged.reviewId)).toEqual({ status: 'stale' })
    expect(managed.trusted.has(definition.key)).toBe(false)

    const switched = rig()
    const beforeSwitch = await switched.list()
    switched.switchAccountDuringReview()
    expect(await switched.trust(beforeSwitch.reviewId)).toEqual({ status: 'unavailable' })
    expect(switched.trusted.has(definition.key)).toBe(false)
    expect(switched.secondAccount).toEqual(new Map([['unrelated-other-account', 'unchanged']]))
  })

  it('does not report a saved trust as failed when the read-back is lost', async () => {
    const { list, trust, trusted, loseReadBack } = rig()
    const { reviewId } = await list()
    loseReadBack()
    expect(await trust(reviewId)).toEqual({ status: 'unconfirmed' })
    expect(trusted.has(definition.key)).toBe(true)
  })

  it('retains both a changed declaration and changed plugin content in the review', async () => {
    const { list, trust, changeDefinition, restart } = rig()
    expect(await trust((await list()).reviewId)).toEqual({ status: 'trusted' })
    changeDefinition()
    expect((await list()).hooks[0].changes).toEqual(['pluginContent', 'command'])
    restart()
    expect((await list()).hooks[0].changes).toEqual(['pluginContent', 'definition'])
  })

  it('does not compare against a cached definition superseded by a terminal approval', async () => {
    const { list, trust, trusted, changeDefinition } = rig()
    expect(await trust((await list()).reviewId)).toEqual({ status: 'trusted' })
    changeDefinition()
    trusted.set(definition.key, `sha256:${'d'.repeat(64)}/${originalContent}`)
    expect((await list()).hooks[0].changes).toEqual(['pluginContent'])
  })

  it('leaves a newer review usable after an older window tries to approve', async () => {
    const { list, trust } = rig()
    const older = await list()
    const newer = await list()
    expect(await trust(older.reviewId)).toEqual({ status: 'stale' })
    expect(await trust(newer.reviewId)).toEqual({ status: 'trusted' })
  })

  it('omits mirrored user hooks from a managed account without claiming the list is complete', async () => {
    const { list, trusted, mirrorUserHook } = rig()
    mirrorUserHook()
    const review = await list()
    expect(review).toMatchObject({ incomplete: true, hooks: [] })
    expect(trusted.has(definition.key)).toBe(false)
  })

  it('reports an active unapproved plugin with no current bundle fingerprint', async () => {
    const { list, omitPluginFingerprint } = rig()
    omitPluginFingerprint()
    expect(await list()).toMatchObject({ incomplete: true, hooks: [] })
  })

  it('reports insufficient evidence when the prior bundle fingerprint is unavailable', async () => {
    const { changeContent, forgetBaseline, list, restart, trust } = rig()
    expect(await trust((await list()).reviewId)).toEqual({ status: 'trusted' })
    restart()
    forgetBaseline()
    changeContent()
    expect((await list()).hooks[0]).toMatchObject({ changes: ['unknown'] })
  })
})
