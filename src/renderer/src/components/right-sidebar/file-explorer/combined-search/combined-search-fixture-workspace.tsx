import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import type {
  SearchFileResult,
  SearchResult
} from '../../../../../../shared/file-search/code-search-types'

export const ROOT = '/fixture/lumen-shop'
const CORPUS: [string, string[]][] = [
  ['src/cart/cartStore.ts', ['export const useCartStore = create((set) => ({', '  items: [],']],
  [
    'src/cart/CartDrawer.tsx',
    [
      'export function CartDrawer({ open }: Props) {',
      '  const items = useCartStore((s) => s.items)',
      '  return <Sheet title="Your cart">'
    ]
  ],
  ['src/cart/useCart.ts', ['export function useCart() {']],
  ['src/cart/cartTotals.ts', ['export function cartTotals(subtotal: number, tax: number) {']],
  ['src/cart/CartBadge.tsx', ['export const CartBadge = ({ count }) => <Badge>{count}</Badge>']],
  [
    'src/cart/cart.test.ts',
    ["describe('cart', () => {", "  it('adds an item to the cart', () => {"]
  ],
  ['public/icons/cart-icon.svg', ['<svg viewBox="0 0 24 24">']],
  ['public/favicon.ico', []],
  [
    'src/billing/reconciliation/monthly-ledger-reconciliation-report-generator.ts',
    ['export function generateReconciliationReport(ledger: Ledger) {']
  ],
  [
    'packages/web/src/features/checkout/components/shopping-cart/hooks/useCartItems.ts',
    ['export function useCartItems() {']
  ],
  [
    'packages/web/src/features/checkout/components/shopping-cart/hooks/useCartTotals.ts',
    ['export function useCartTotals() {']
  ],
  ['src/checkout/subtotal.ts', ['export const subtotal = (items: Item[]) => items.length']],
  ['package.json', ['  "name": "lumen-shop",']],
  ['README.md', ['# Lumen shop']]
]
for (let n = 1; n <= 300; n += 1) {
  const id = String(n).padStart(3, '0')
  CORPUS.push([
    `src/i18n/generated/strings-${id}.ts`,
    [0, 1, 2, 3].map((k) => `export const STRING_${id}_${k} = t('key.${id}.${k}')`)
  ])
}
export const PATHS = CORPUS.map(([path]) => path)
const TREE: [string, boolean][] = [
  ['public', true],
  ['src', true],
  ['package.json', false],
  ['README.md', false],
  ['tsconfig.json', false]
]

export function searchText(
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean,
  regex: boolean
) {
  if (query.trim().length < 2) {
    return null
  }
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (wholeWord) {
    source = `\\b(?:${source})\\b`
  }
  let pattern: RegExp
  try {
    pattern = new RegExp(source, caseSensitive ? '' : 'i')
  } catch {
    return { files: [], totalMatches: 0, truncated: false } satisfies SearchResult
  }
  const files: SearchFileResult[] = []
  let totalMatches = 0
  for (const [path, lines] of CORPUS) {
    const matches = lines.flatMap((lineContent, index) => {
      const hit = pattern.exec(lineContent)
      return hit
        ? [{ line: index + 1, column: hit.index + 1, matchLength: hit[0].length, lineContent }]
        : []
    })
    if (matches.length > 0) {
      totalMatches += matches.length
      files.push({ filePath: `${ROOT}/${path}`, relativePath: path, matches })
    }
  }
  return { files, totalMatches, truncated: false } satisfies SearchResult
}

export function FixtureTree(): React.JSX.Element {
  return (
    <div className="py-2">
      {TREE.map(([name, isDir]) => (
        <div key={name} className="flex items-center gap-1 px-2 py-1 text-xs">
          {isDir ? (
            <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
          ) : (
            <span className="size-3 shrink-0" />
          )}
          {isDir ? (
            <FolderIcon
              folderPath={name}
              open={false}
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : (
            <FileTypeIcon filePath={name} className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{name}</span>
        </div>
      ))}
    </div>
  )
}
