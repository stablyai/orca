import { describe, expect, it } from 'vitest'
import { translateResult } from './agent-browser-bridge-result'
import { PASSWORD_VALUE_MASK, maskPasswordValueLengths } from './agent-browser-password-mask'

const bullets = (count: number): string => '•'.repeat(count)

describe('maskPasswordValueLengths', () => {
  it('shows every filled password textbox with the same fixed mask', () => {
    const snapshot = [
      '- form',
      `  - textbox "Username" [ref=e1]: e2e-alice`,
      `  - textbox "Password" [ref=e2]: ${bullets(25)}`,
      `  - textbox "PIN" [ref=e3]: ${bullets(4)}`,
      `  - textbox "Code" [ref=e5] hint="name:otp": ${bullets(6)}`,
      '  - button "Sign in" [ref=e4]'
    ].join('\n')
    const masked = String(maskPasswordValueLengths(snapshot))
    expect(masked).toContain('textbox "Password" [ref=e2]: ••••••••\n')
    expect(masked).toContain('textbox "PIN" [ref=e3]: ••••••••\n')
    expect(masked).toContain('textbox "Code" [ref=e5] hint="name:otp": ••••••••\n')
    expect(masked).not.toContain(bullets(9))
    expect(masked).toContain('textbox "Username" [ref=e1]: e2e-alice')
  })

  it('leaves an empty password field, other roles and mixed values alone', () => {
    const text = [
      '- textbox "Password" [ref=e2]',
      `- heading "${bullets(3)}" [ref=e5]: ${bullets(3)}`,
      `- textbox "Note" [ref=e6]: a${bullets(3)}`,
      `- textbox "Note" [ref=e6]: abc: ${bullets(3)}`,
      `- heading "Type into the textbox" [ref=e7]: ${bullets(3)}`
    ].join('\n')
    expect(maskPasswordValueLengths(text)).toBe(text)
  })

  it('walks nested results, such as action effects and batch steps', () => {
    const result = {
      snapshot: `- textbox "Password" [ref=e2]: ${bullets(12)}`,
      effects: [{ delta: `+ textbox "Password" [ref=e2]: ${bullets(7)}` }],
      refs: { e2: { role: 'textbox', name: 'Password' } },
      count: 3,
      ok: true,
      missing: null
    }
    expect(maskPasswordValueLengths(result)).toEqual({
      ...result,
      snapshot: `- textbox "Password" [ref=e2]: ${PASSWORD_VALUE_MASK}`,
      effects: [{ delta: `+ textbox "Password" [ref=e2]: ${PASSWORD_VALUE_MASK}` }]
    })
  })

  it('is applied to every successful agent-browser reply', () => {
    const stdout = JSON.stringify({
      success: true,
      data: { snapshot: `- textbox "Password" [ref=e2]: ${bullets(25)}` }
    })
    expect(translateResult(stdout)).toEqual({
      ok: true,
      result: { snapshot: `- textbox "Password" [ref=e2]: ${PASSWORD_VALUE_MASK}` }
    })
  })
})
