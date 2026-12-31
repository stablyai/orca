import { cn } from '@/lib/class-names'

/**
 * Compact tree: a row's secondary marks always show in a wide sidebar and on hover or keyboard focus in a narrow one.
 * Clipped rather than unmounted, so the keyboard can still reach them.
 */
export const COMPACT_TREE_REVEAL = cn(
  'can-hover:@max-[300px]/card-body:w-0 can-hover:@max-[300px]/card-body:overflow-hidden can-hover:@max-[300px]/card-body:opacity-0',
  'can-hover:@max-[300px]/card-body:group-hover:w-auto can-hover:@max-[300px]/card-body:group-hover:opacity-100 can-hover:@max-[300px]/card-body:group-hover/tree-row:w-auto can-hover:@max-[300px]/card-body:group-hover/tree-row:opacity-100',
  'can-hover:@max-[300px]/card-body:group-focus-visible:w-auto can-hover:@max-[300px]/card-body:group-focus-visible:opacity-100 can-hover:@max-[300px]/card-body:group-has-[:focus-visible]:w-auto can-hover:@max-[300px]/card-body:group-has-[:focus-visible]:opacity-100 can-hover:@max-[300px]/card-body:group-has-[:focus-visible]/tree-row:w-auto can-hover:@max-[300px]/card-body:group-has-[:focus-visible]/tree-row:opacity-100',
  'can-hover:@max-[300px]/card-body:has-[:focus-visible]:w-auto can-hover:@max-[300px]/card-body:has-[:focus-visible]:opacity-100',
  'can-hover:@max-[300px]/card-body:has-[button[aria-expanded=true]]:w-auto can-hover:@max-[300px]/card-body:has-[button[aria-expanded=true]]:opacity-100'
)
