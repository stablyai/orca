import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const FORMULAS = [
  'The value is $T_W$ in this example.',
  'A single atom $\\sum_{i=1}^{n} x_i$ stays on one line.',
  'A wide one $\\frac{aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}{bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb}$ overflows.'
]

const render = (): React.JSX.Element => (
  <div className="flex flex-col gap-4 bg-background p-4 text-foreground">
    {[13, 16].map((size) => (
      <div key={size} className="max-w-[340px]" style={{ fontSize: `${size}px` }}>
        {FORMULAS.map((content) => (
          <NativeChatMarkdown key={content} content={content} />
        ))}
      </div>
    ))}
  </div>
)

// Fitting inline formulas must not grow a scrollbar; the wide one still scrolls (#56850).
export const inlineMathOverflow = defineFixture({
  width: 400,
  render
})
