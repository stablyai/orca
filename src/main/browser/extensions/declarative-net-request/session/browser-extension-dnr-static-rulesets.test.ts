import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  acquireDnrStaticRuleset,
  readDnrManifestRulesets
} from './browser-extension-dnr-static-rulesets'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-dnr-ruleset-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('loads a static ruleset file that starts with a UTF-8 BOM, like Chrome', async () => {
  const rules = [{ id: 1, action: { type: 'block' }, condition: { urlFilter: '||ads.example^' } }]
  await writeFile(join(dir, 'rules.json'), `\uFEFF${JSON.stringify(rules)}`)
  const [ruleset] = readDnrManifestRulesets({
    declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true, path: 'rules.json' }] }
  })

  const built = await acquireDnrStaticRuleset(
    { id: 'abcdefghijklmnopabcdefghijklmnop', path: dir, version: '1.0.0' },
    ruleset
  )

  expect(built?.ruleCount).toBe(1)
})
