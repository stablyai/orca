import { expect, it } from 'vitest'
import { getCellRun, updateSession } from './ipynb-kernel-store'
import { markRunCommitted, startRun } from './ipynb-kernel-runs'

it('treats prototype-named cell ids as ordinary run keys', () => {
  const filePath = '/project/cell-ids.ipynb'
  expect(getCellRun(filePath, 'constructor')).toBeUndefined()
  expect(getCellRun(filePath, 'toString')).toBeUndefined()
  markRunCommitted(filePath, 'constructor')
  expect(getCellRun(filePath, 'constructor')).toBeUndefined()

  updateSession(filePath, () => ({
    runs: { constructor: { ...startRun(), outputs: [{ output_type: 'stream', text: '42' }] } }
  }))
  expect(getCellRun(filePath, 'constructor')?.outputs).toEqual([
    { output_type: 'stream', text: '42' }
  ])
})
