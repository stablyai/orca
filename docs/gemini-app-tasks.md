# Gemini App Tasks on macOS

This experimental destination uses the signed-in local Gemini app. Send only text that you
intend to share with the account selected in Gemini. Check that account and its permissions
before delegating. Orca cannot verify the account, the model or the remaining allowance.
Gemini CLI, Antigravity and API credentials are separate.

## Prepare a chat

1. Run the macOS build with the bundled helper. Allow Accessibility in System Settings when
   you choose to use this integration. Orca does not request or grant access automatically.
2. Open one unminimized Gemini window, show the sidebar, select Tasks and start a blank task.
   Leave folders and files detached. Type `Orca` in the empty composer without sending it.
   This single-use marker lets the helper distinguish the prepared window from a personal draft.
3. Return to Orca and explicitly select **Gemini App (macOS · Tasks)** in a local chat.
   Send a public text request. The app receives your text and instructions to mark the answer
   with unique lines. It does not receive your workspace as an attachment.
4. Keep that conversation selected and the composer empty for follow-ups. Check citations
   and review any permission requests in Gemini yourself. Do not approve unexpected changes.

A fresh structured worker needs its own prepared window. Give it a self-contained public task
description. An existing bot may delegate a task, but Gemini App cannot host a bot. New scheduled runs are hidden
until the same prepared chat and session reuse can be verified on macOS. Other runs may fail if the app
is busy, the Mac is locked, a session changes or Accessibility cannot identify the controls.
Event triggers and remote, SSH, WSL, terminal and mobile execution are unsupported.

## Failures and recovery

Orca serializes sends across profiles on the Mac. It records a pending operation before changing
the draft. A replay with the same identity can observe a sent task or return its saved answer.
A different attempt cannot take over that task. After a crash, a timeout, a changed selection or
an uncertain cancellation, check the original conversation before starting anything new. Closing
Orca does not stop Gemini. A task can finish in Gemini without a recognized answer in Orca.

The helper stores private JSON receipts under the active Orca profile's `gemini-app` folder.
They include hashed identifiers, the status and completed answer text. They persist across restarts
and currently need manual removal for erasure. Deleting them loses duplicate protection.
Disabling the agent or reverting the code leaves those files and any Gemini conversations in place.
