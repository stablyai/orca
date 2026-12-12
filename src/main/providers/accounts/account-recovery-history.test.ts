import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { BYTE_ORDER_MARK } from '../../../shared/text/byte-order-mark'
import { hasClaudeNonSubscriptionSettingsEnv } from './account-recovery-history'

let dir: string | undefined

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
  }
})

it('reads the API key env from a Claude settings.json saved with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'claude-settings-bom-'))
  const settings = JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-test' } })
  await writeFile(join(dir, 'settings.json'), `${BYTE_ORDER_MARK}${settings}`)
  expect(await hasClaudeNonSubscriptionSettingsEnv(dir)).toBe(true)
})
