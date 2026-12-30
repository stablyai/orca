import { expect, it } from 'vitest'
import { providerTitleKeepsScript } from './conversation-title-script'

it('keeps a CJK first-message name when the provider title is English-only', () => {
  expect(
    providerTitleKeepsScript('解释 OTP 和 FeatureId.xlsx 的 API', 'Explain OTP and FeatureId API')
  ).toBe(false)
  expect(providerTitleKeepsScript('ログイン画面の修正', 'Fix the login screen')).toBe(false)
  expect(providerTitleKeepsScript('로그인 화면 수정', 'Fix the login screen')).toBe(false)
})

it('accepts provider titles that stay in the first message script or refine Latin text', () => {
  expect(
    providerTitleKeepsScript('解释 OTP 和 FeatureId.xlsx 的 API', '解释 OTP 与 FeatureId 接口')
  ).toBe(true)
  expect(providerTitleKeepsScript('Explain OTP and FeatureId.xlsx API', 'Explain OTP API')).toBe(
    true
  )
  expect(providerTitleKeepsScript(undefined, 'Login redirect loop')).toBe(true)
})
