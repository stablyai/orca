import { strict as assert } from 'node:assert'
import { test } from 'vitest'

import { repairTranslatedValue } from './locale-translation-policy.mjs'

const repair = (enValue, localeValue) =>
  repairTranslatedValue({ key: 'test.particles', enValue, localeValue, locale: 'ko' })

test('Korean repairs keep the comparative 보다 and pair particles with a swapped noun', () => {
  assert.equal(repair('View all', '모두 보다'), '모두 보기')
  assert.equal(repair('View: {{name}}', '보다: {{name}}'), '보기: {{name}}')
  assert.equal(
    repair('Larger than the {{limit}} preview limit', '미리보기 한도 {{limit}}보다 큽니다'),
    '미리보기 한도 {{limit}}보다 큽니다'
  )
  assert.equal(
    repair('This workspace and its children', '이 작업 공간과 하위 항목'),
    '이 워크스페이스와 하위 항목'
  )
  assert.equal(repair('Open the workspace', '작업 영역을 엽니다'), '워크스페이스를 엽니다')
  assert.equal(repair('It is a workspace', '작업 영역이고'), '워크스페이스이고')
  assert.equal(
    repair('Could not read the pull request', '풀 리퀘스트를 읽을 수 없습니다'),
    'PR을 읽을 수 없습니다'
  )
})

test('Korean repairs keep suffixes, the copula and hedged particles attached to a product name', () => {
  assert.equal(repair('Sign in for Relay', 'Relay용 로그인'), 'Relay용 로그인')
  assert.equal(
    repair('It is a newer Quibo.', '더 최신 버전의 Quibo입니다.'),
    '더 최신 버전의 Quibo입니다.'
  )
  assert.equal(repair('From GitHub or Linear', 'GitHub나 Linear에서'), 'GitHub나 Linear에서')
  assert.equal(repair('Jira issues', 'Jira이슈'), 'Jira 이슈')
  assert.equal(repair('Quibo usage', 'Quibo용도'), 'Quibo 용도')
  assert.equal(repair('GitHub will merge', 'GitHub이(가) 병합합니다'), 'GitHub이(가) 병합합니다')
})
