import { strict as assert } from 'node:assert'
import { test } from 'vitest'

import { repairTranslatedValue } from './locale-translation-policy.mjs'

test('terminal cursor labels keep the word for a screen cursor in any casing', () => {
  const repair = (enValue, localeValue) =>
    repairTranslatedValue({ key: 'test.cursor', enValue, localeValue, locale: 'ko' })

  assert.equal(repair('Cursor shape', '커서 모양'), '커서 모양')
  assert.equal(repair('Cursor Blink', '커서 깜빡임'), '커서 깜빡임')
  assert.equal(repair('Open in Cursor', '커서로 열기'), 'Cursor로 열기')
})

test('Japanese clone guidance preserves SSH agents without exempting product Agent copy', () => {
  const repair = (key, enValue, localeValue) =>
    repairTranslatedValue({ key, enValue, localeValue, locale: 'ja' })

  assert.equal(
    repair(
      'repoClone.guidance.runsOnTargetHost',
      'The clone runs non-interactively (BatchMode=yes) on the machine that will hold the repository, using the SSH keys and agent on that machine rather than the ones on this computer.',
      'SSH キーとエージェントを使用します。'
    ),
    'SSH キーとエージェントを使用します。'
  )
  assert.equal(
    repair(
      'repoClone.guidance.sshPassphrase',
      'A passphrase-protected key cannot prompt there, so load it into an agent on that machine (ssh-add) and retry.',
      'そのマシンのエージェントにキーを読み込んで（ssh-add）、再試行してください。'
    ),
    'そのマシンのエージェントにキーを読み込んで（ssh-add）、再試行してください。'
  )
  assert.equal(repair('test.agent', 'Launch agent', 'エージェントを起動'), 'Agent を起動')
  assert.equal(
    repair('repoClone.guidance.runsOnTargetHost.product', 'Launch agent', 'エージェントを起動'),
    'Agent を起動'
  )
})
