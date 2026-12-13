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
