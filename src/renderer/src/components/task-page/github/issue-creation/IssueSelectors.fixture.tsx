import { defineFixture } from '@/component-fixtures/component-fixture'
import { GitHubIssueLabelSelector } from './IssueSelectors'

// Why: gh's unknown fallback is one stderr line, usually a request URL with no break points.
const LONG_URL_ERROR =
  'GitHub request failed: Get "https://ghe.engineeringplatform.example.internal/api/v3/repos/platformteam/widgetplatformservice/labels": EOF'

export const longUrlError = defineFixture({
  width: 320,
  render: () => (
    <div className="p-3">
      <GitHubIssueLabelSelector
        labels={[]}
        selectedLabels={[]}
        loading={false}
        error={LONG_URL_ERROR}
        disabled={false}
        onChange={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector('button')?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})
