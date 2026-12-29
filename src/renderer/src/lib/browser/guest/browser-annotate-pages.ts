type Registration = { surface: () => HTMLElement | null; lastInteraction: number }

export const browserAnnotatePages = new Map<string, Registration>()
