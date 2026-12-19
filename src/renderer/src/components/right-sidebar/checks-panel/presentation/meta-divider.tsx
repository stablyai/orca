/** The thin `|` between byline and summary parts; inline-block so it also sits in truncating text. */
export function MetaDivider(): React.JSX.Element {
  return <span aria-hidden className="mx-2 inline-block h-3 w-px shrink-0 bg-border align-[-2px]" />
}
