// One phone speech download at a time for the whole app, so a remounted settings screen sees the one already running.
type ActiveSpeechDownload = { readonly locale: string; readonly done: Promise<void> }

let active: ActiveSpeechDownload | null = null

export function activeSpeechDownload(): ActiveSpeechDownload | null {
  return active
}

// Null while another download runs; `done` settles once it is over and the slot is free again.
export function startSpeechDownload(
  locale: string,
  run: (locale: string) => Promise<boolean>
): ActiveSpeechDownload | null {
  if (active !== null) {
    return null
  }
  const started: ActiveSpeechDownload = {
    locale,
    done: run(locale)
      .catch(() => false)
      .then(() => {
        active = null
      })
  }
  active = started
  return started
}
