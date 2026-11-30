# AGENTS.md — Chat composer and its neighbours

The composer never renders alone. Any change to the composer, or to anything rendered above or
below it, must consider every component around it:

- find bar (overlay, top right of the transcript)
- Jump to latest
- worker island: folded pill and open list
- docked task list
- goal banner
- question card (replaces the composer; the goal banner hides while it shows)
- queued messages
- the composer itself (`editor/NativeChatComposerField.tsx`)
- the joined dock card (`../pane/dock/NativeChatDockJoinedCardHost.tsx`, using `../pane/dock/native-chat-dock-joined-card.tsx`),
  joined to the top of the composer or of the question card standing in for it (standalone with an 8px gap
  above approval cards and folded question strips), hosting:
  - the sign-in recovery card (`../host-access/NativeChatSignInCard.tsx`, priority 1; two-surface
    ownership with transcript sign-in rows via `../host-access/native-chat-sign-in-visibility.ts`)
  - the usage-limit card (`../usage/NativeChatUsageLimitCard.tsx`, priority 2; shares the single
    joined-card polite live region and focus recovery controller)

For each change, check:

- stacking order: rows keep the order they render in on main (`../NativeChatStructuredSession.tsx`)
- gaps between rows, and that nothing overlaps or covers another row
- shared left and right edges, and that the icon column lines up
- the narrowest width (320px) as well as 390px and 720px, in both dark and light themes

Render the surroundings fixture before and after the change and compare:

```bash
pnpm fixtures:shot native-chat/composer/ComposerSurroundings --theme both
```

Fixture: [`ComposerSurroundings.fixture.tsx`](./ComposerSurroundings.fixture.tsx). When you add a
neighbour or change where one renders, add it to the fixture and to the list above.
