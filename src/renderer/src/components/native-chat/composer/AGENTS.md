# AGENTS.md — Chat composer and its neighbours

The composer never renders alone. Any change to the composer, or to anything rendered above or
below it, must consider every component around it:

- find bar (overlay, top right of the transcript)
- Jump to latest
- worker island: folded pill and open list
- question or approval card (replaces the composer, or sits above it while an IME message is being typed;
  the goal banner and MCP tray hide while it shows)
- pinned prompt buttons (`pinned-prompts/NativeChatPinnedPromptButtons.tsx`), above the tray stack; hidden while a
  question shows or the chat is read-only
- composer tray stack (`tray/NativeChatComposerTrayStack.tsx`): Tasks (portaled from the transcript), goal banner, MCP tray, and queued messages, tucked behind the composer when joined or standalone when detached
- the composer itself (`editor/NativeChatComposerField.tsx`)
- notices in their own box above the composer and any usage-limit card (`controls/NativeChatComposerNotices.tsx`), a shared chat that was
  taken back among them (`../../bots/chat-tree/use-ended-chat-share-notices.ts`, in a bot's Home Chat only)
- the usage-limit card (`../usage/NativeChatUsageLimitCard.tsx`), joined to the top of the composer or of the
  question card standing in for it (`../pane/dock/native-chat-dock-joined-card.tsx`)
- the "Press Esc again to stop" toast (`controls/NativeChatEscapeStopToast.tsx`): floats for two seconds above
  the composer and any notice or usage-limit card on it, over the tray stack, without moving either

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
