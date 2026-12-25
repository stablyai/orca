import { expect, it } from 'vitest'
import { driveIdOf } from './google-drive-files'

it('takes the outer Drive target even when another link appears in a parameter or fragment', () => {
  const nested = 'https://docs.google.com/document/d/other_456/edit'
  expect(driveIdOf(`https://drive.google.com/open?id=report_123&next=${nested}`)).toBe('report_123')
  expect(driveIdOf(`https://drive.google.com/drive/folders/team_123#${nested}`)).toBe('team_123')
})

it('reads an id parameter pasted with the punctuation around it', () => {
  expect(driveIdOf('https://drive.google.com/open?id=report_123).')).toBe('report_123')
})
