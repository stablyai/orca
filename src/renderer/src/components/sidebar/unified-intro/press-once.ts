/** The offer turns into the callout, so a double-click on one must not answer the other. */
export const pressOnce = (run: () => void) => (event: React.MouseEvent) => {
  if (event.detail <= 1) {
    run()
  }
}
