export function DiffCommentQuote({ quote }: { quote?: string }): React.JSX.Element | null {
  if (!quote) {
    return null
  }
  return (
    <div className="orca-diff-comment-quote">
      <div className="orca-diff-comment-quote-text">{quote}</div>
    </div>
  )
}
