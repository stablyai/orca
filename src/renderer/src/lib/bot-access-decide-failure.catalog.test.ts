import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const LOCALES = ['en', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'tr', 'zh-Hant', 'zh']
const dir = join(__dirname, '../i18n/locales')
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()

describe.each(LOCALES)('%s access-request failure lines', (locale) => {
  const lines = JSON.parse(readFileSync(join(dir, `${locale}.json`), 'utf8')).bots.accessRequest

  it('names the requester where a person was not added', () => {
    expect(placeholders(lines.grantedNotAdded)).toEqual(['person'])
  })

  it('takes a computer name only in the named sign-in line', () => {
    expect(placeholders(lines.signInToAnswer)).toEqual(['computer'])
    expect(placeholders(lines.signInToAnswerHere)).toEqual([])
    expect(placeholders(lines.signInToAnswerUnnamed)).toEqual([])
  })

  it('keeps the here, unnamed, and named sign-in lines apart', () => {
    expect(lines.signInToAnswerHere).not.toBe(lines.signInToAnswer)
    expect(lines.signInToAnswerUnnamed).not.toBe(lines.signInToAnswerHere)
    expect(lines.signInToAnswerUnnamed).not.toBe(lines.signInToAnswer)
  })
})
