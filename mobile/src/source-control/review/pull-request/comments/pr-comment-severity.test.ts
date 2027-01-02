import { expect, it } from 'vitest'
import { prCommentSeverity, withoutSeverityLine } from './pr-comment-severity'

it('reads the severity past a review icon and keeps the emphasized finding', () => {
  const body = `<!-- coderabbit-ai-generated:v1 -->

**<picture><img src="https://storage.googleapis.com/coderabbit_public_assets/review-comment-icons-v1/major-16.svg" width="16" height="16" align="absmiddle" alt=""></picture> Major** · **Stability & Availability** · **Quick win**

**Cancel the held press.**`
  expect(prCommentSeverity(body)).toBe('major')
  expect(withoutSeverityLine(body).trim()).toBe('**Cancel the held press.**')
})
