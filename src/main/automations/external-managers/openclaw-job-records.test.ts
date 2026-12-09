import { expect, it } from 'vitest'
import { mapOpenClawJobs } from './openclaw-job-records'

it('keeps the full prompt for search while the list preview stays truncated', () => {
  const prompt =
    'Read the repository and collect the results of the scheduled maintenance tasks. Include every failed check and its diagnostic details. Finish with the deployment checklist.'
  const [job] = mapOpenClawJobs('openclaw:local', [
    { id: 'maintenance', payload: { message: prompt } }
  ])
  expect(job.prompt).toBe(prompt)
  expect(job.promptPreview).toBe(`${prompt.slice(0, 117)}...`)
})

it('cuts the preview before an emoji rather than keeping half of it', () => {
  const prompt = `${'x'.repeat(116)}\u{1F600}${'y'.repeat(10)}`
  const [job] = mapOpenClawJobs('openclaw:local', [{ id: 'emoji', payload: { message: prompt } }])
  expect(job.promptPreview).toBe(`${'x'.repeat(116)}...`)
  expect(job.name).toBe(`${'x'.repeat(116)}...`)
})
