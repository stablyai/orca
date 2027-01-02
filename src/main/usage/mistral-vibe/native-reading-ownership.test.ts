import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { scanMistralVibeUsage } from './scanner'
import { vibeUsageHash } from './live-usage-index'
import { rollupIntegrity } from './ledger-scan-recovery'
import type { VibeSessionRollup } from './types'

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'reconciles copies by source while a different relative store honors a deletion',
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'vibe-source-ownership-'))
    const a = join(profile, 'A'),
      b = join(profile, 'B')
    const worktrees = ['first', 'second'].map((path) => ({
      path: join(profile, path),
      repoId: 'repo',
      worktreeId: path,
      displayName: path
    }))
    const id = '11111111-1111-4111-8111-111111111111'
    const removed = '22222222-2222-4222-8222-222222222222'
    const metadata = async (root: string, session: string, tokens: number, day: number) => {
      const directory = join(root, `session_20260101_000000_${session.slice(0, 8)}`)
      await mkdir(directory, { recursive: true })
      const file = join(directory, 'meta.json')
      await writeFile(
        file,
        JSON.stringify({
          session_id: session,
          start_time: '2026-01-01T00:00:00Z',
          end_time: `2026-01-0${day}T00:00:00Z`,
          config: { active_model: 'm' },
          stats: {
            session_prompt_tokens: tokens,
            session_completion_tokens: 0,
            input_price_per_million: 3
          }
        })
      )
      return file
    }
    const configure = (price?: number) =>
      writeFile(
        join(a, 'config.toml'),
        [
          '[session_logging]',
          'save_dir="sessions"',
          ...(price === undefined ? [] : ['[models.m]', `input_price=${price}`]),
          ''
        ].join('\n')
      )
    const scan = (cache: VibeSessionRollup[] = [], homes = [a, b]) =>
      scanMistralVibeUsage(worktrees, homes, undefined, cache, profile)
    try {
      await mkdir(a)
      await configure(2)
      const first = join(worktrees[0].path, 'sessions'),
        second = join(worktrees[1].path, 'sessions'),
        copy = join(b, 'logs', 'session')
      const deleted = await metadata(first, removed, 5, 1)
      const denied = await metadata(second, id, 9, 2)
      await metadata(copy, id, 4, 1)
      const initial = await scan()
      expect(initial.sessions.map((row) => row.totalTokens).sort()).toEqual([5, 9])
      await rm(deleted)
      await chmod(denied, 0)
      await configure(9)
      const partial = await scan(initial.processedFiles)
      expect(partial.scanWarning).toContain(a)
      expect(partial.sessions).toHaveLength(1)
      expect(partial.sessions[0]).toMatchObject({ totalTokens: 9, estimatedCostUsd: 0.000081 })
      expect(partial.processedFiles[0].readingHomes).toEqual([vibeUsageHash(a)])
      expect((await scan(partial.processedFiles)).ledgerChanged).toBe(false)
      await configure()
      const historical = await scan(partial.processedFiles)
      expect(historical.sessions[0].estimatedCostUsd).toBeCloseTo(0.000027, 12)
      await metadata(copy, id, 2, 3)
      const newer = await scan(historical.processedFiles)
      expect(newer.sessions[0].totalTokens).toBe(2)
      expect(newer.processedFiles[0].readingHomes).toEqual([vibeUsageHash(b)])
      const removedOwner = await scan(newer.processedFiles, [b])
      expect(removedOwner.scanWarning).toBeNull()
      expect(removedOwner.processedFiles[0].readingSources?.map((source) => source.home)).toEqual([
        vibeUsageHash(b)
      ])
      await rm(denied)
      const repaired = await scan(newer.processedFiles)
      expect(repaired.scanWarning).toBeNull()
      expect(repaired.sessions).toEqual((await scan()).sessions)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([true, false])(
  'preserves price provenance when migrating denied v5 history with a path index: %s',
  async (indexed) => {
    const profile = await mkdtemp(join(tmpdir(), 'vibe-price-provenance-'))
    const home = join(profile, 'H')
    const store = join(home, 'logs', 'session')
    const directory = join(store, 'session_20260101_000000_11111111')
    const scan = (rows?: VibeSessionRollup[]) =>
      scanMistralVibeUsage([], [home], undefined, rows, profile)
    await mkdir(directory, { recursive: true })
    try {
      await writeFile(
        join(directory, 'meta.json'),
        JSON.stringify({
          session_id: '11111111-1111-4111-8111-111111111111',
          start_time: '2026-01-01T00:00:00Z',
          end_time: '2026-01-01T01:00:00Z',
          config: { active_model: 'm' },
          stats: {
            session_prompt_tokens: 3,
            session_cached_tokens: 1,
            session_completion_tokens: 2,
            input_price_per_million: 3,
            cached_input_price_per_million: 0
          }
        })
      )
      const config = join(home, 'config.toml')
      await writeFile(config, '[models.m]\ninput_price=2\noutput_price=4\n')
      const { readingSources, ...legacy } = (await scan()).processedFiles[0]
      const { reading } = readingSources![0]
      legacy.recoveryReading = {
        ...reading,
        event: { ...reading.event, rates: { input: 2, cached: 2, output: 4 } }
      }
      legacy.integrity = rollupIntegrity(legacy)
      if (!indexed) {
        await rm(join(profile, 'orca-mistral-vibe-native-sources.json'))
      }
      await chmod(store, 0)
      await writeFile(config, '[models.m]\ninput_price=9\ncached_input_price=0\n')
      const repriced = await scan([legacy])
      expect(repriced.sessions[0].estimatedCostUsd).toBe(0.000026)
      await rm(config)
      const reopened = await scan(JSON.parse(JSON.stringify(repriced.processedFiles)))
      expect(reopened.sessions[0]).toMatchObject({
        estimatedCostUsd: indexed ? 0.000014 : 0.000026,
        unpricedTokens: 0
      })
    } finally {
      await chmod(store, 0o700)
      await rm(profile, { recursive: true, force: true })
    }
  }
)
