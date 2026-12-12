import { describe, expect, it } from 'vitest'
import { isLiteralQuery, planSessionSearchQuery } from './session-search-query-planner'

describe('isLiteralQuery', () => {
  it('treats error: and warning: prefixes followed by whitespace or EOL as literal', () => {
    expect(isLiteralQuery('error: cannot connect to the server')).toBe(true)
    expect(isLiteralQuery('warning: the hook did not run')).toBe(true)
    expect(isLiteralQuery('error:')).toBe(true)
    expect(isLiteralQuery('warning:')).toBe(true)
    expect(isLiteralQuery('error:ECONNREFUSED')).toBe(true)
  })

  it('does not treat words ending in error: or warning: or bare prose words as literal', () => {
    expect(isLiteralQuery('myerror: something failed')).toBe(false)
    expect(isLiteralQuery('mywarning: something failed')).toBe(false)
    expect(isLiteralQuery('how to handle error in login')).toBe(false)
    expect(isLiteralQuery('suppress warning on startup')).toBe(false)
  })

  it('still recognizes Error, Exception, and Traceback tokens as literal', () => {
    expect(isLiteralQuery('Error connecting to host')).toBe(true)
    expect(isLiteralQuery('Unhandled Exception in worker')).toBe(true)
    expect(isLiteralQuery('Traceback most recent call last')).toBe(true)
  })
})

describe('planSessionSearchQuery', () => {
  it('preserves stop words in body and terms for error: and warning: queries', () => {
    const plan = planSessionSearchQuery('error: file is not in this folder')
    expect(plan.literal).toBe(true)
    expect(plan.body).toEqual(['error', 'file', 'is', 'not', 'in', 'this', 'folder'])
    expect(plan.terms).toEqual(['error', 'file', 'is', 'not', 'in', 'this', 'folder'])

    const warningPlan = planSessionSearchQuery('warning: the hook did not run')
    expect(warningPlan.literal).toBe(true)
    expect(warningPlan.body).toEqual(['warning', 'the', 'hook', 'did', 'not', 'run'])
  })
})
