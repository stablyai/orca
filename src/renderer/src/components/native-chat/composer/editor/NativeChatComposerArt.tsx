export function ComposerStrip(): React.JSX.Element {
  return <div aria-hidden="true" className="native-chat-composer-decoration" />
}

export function ComposerCorners(): React.JSX.Element {
  return (
    <div aria-hidden="true" className="native-chat-composer-corners">
      <span />
      <span />
    </div>
  )
}
