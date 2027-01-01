import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { FileExplorerScopeNotice } from '../panel/FileExplorerScopeNotice'
import { CombinedSearchHarness } from './CombinedSearchHarness'

const focusField = (frame: HTMLElement): void => {
  frame.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus()
}

export const empty = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="" />
})
export const emptyFocused = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="" />,
  interact: focusField
})
export const shortNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const shortWide = defineFixture({
  width: 420,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const oneHit = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="favicon" />
})
export const manyTextHits = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="const" />
})
export const longNamesNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="reconciliation" />
})
export const noResults = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="zebra42" />
})
export const filterActive = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="" initialInclude="src/**" />
})
export const shortMedium = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const refineNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="ts" cappedNames />
})
export const longFilterNarrow = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness
      initialQuery=""
      initialInclude="src/**"
      initialExclude="dist/**, node_modules/**"
    />
  )
})
export const textUnavailable = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" textUnavailable initialLatched />
})
export const textUnavailableNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" textUnavailable initialLatched />
})

// Explicit content intent: typing lists names, and text runs only once the user asks for it.
export const searchTextNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const noFilesNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="zebra42" />
})
export const oneChar = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="z" />
})
export const oneCharNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="z" />
})
export const searching = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched stayPending />
})
export const searchingNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched stayPending />
})
export const textResults = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched />
})
export const textResultsNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched />
})
export const namesNoTextMatches = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="favicon" initialLatched />
})
export const namesNoTextMatchesNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="favicon" initialLatched />
})
export const nameQueryTooLarge = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery={'cart'.repeat(70)} nameQuerySkipped />
})
export const nameQueryTooLargeNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery={'cart'.repeat(70)} nameQuerySkipped />
})
export const timeoutLocal = defineFixture({
  width: 300,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-local" />
  )
})
export const timeoutLocalNarrow = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-local" />
  )
})
export const timeoutPaired = defineFixture({
  width: 300,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-paired" />
  )
})
export const timeoutPairedNarrow = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-paired" />
  )
})

export const scopedText = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched scopeLabel="src/cart" />
})
export const scopedDeepNarrow = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness
      initialQuery="cart"
      initialLatched
      scopeLabel="packages/web/src/features/checkout/components/shopping-cart/hooks"
    />
  )
})
export const textErrorNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="error" />
})
export const sparseNotice = defineFixture({
  width: 300,
  render: () => (
    <FileExplorerScopeNotice returnRoot={null} onSelectRoot={() => {}} disabled={false} sparse />
  )
})

export const cappedText = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="capped" />
})
export const textTooLong = defineFixture({
  width: 300,
  render: () => (
    <CombinedSearchHarness initialQuery={'cart'.repeat(2250)} initialLatched nameQuerySkipped />
  )
})

export const includePatternTooLong = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched initialInclude={'x'.repeat(9000)} />
  )
})

export const excludePatternTooLong = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched initialExclude={'x'.repeat(9000)} />
  )
})
export const folderHits = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="checkout" />
})
