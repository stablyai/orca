// Cropped terminal captures, with local paths removed. The screen reader stores composer text separately.
export const pendingInputs = [
  {
    name: 'prefill',
    agent: 'claude',
    lines: [
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      '❯',
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      '  ⚠ Pre-filled prompt · review before pressing Enter',
      '  ⏸ manual mode on'
    ],
    draft: 'use the hotfix branch',
    expected: 'draft'
  },
  {
    name: 'stashPending',
    agent: 'claude',
    lines: [
      '                                                                                                         draft stashed',
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      '❯',
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      '  ⏸ manual mode on'
    ],
    draft: null,
    expected: 'draft'
  },
  {
    name: 'stashBack',
    agent: 'claude',
    lines: [
      '✻ Crunched for 0s · done 9:45 PM',
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      '❯',
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      '  ⏸ manual mode on'
    ],
    draft: 'use the hotfix branch',
    expected: 'draft'
  },
  {
    name: 'ctrlJ',
    agent: 'codex',
    lines: [
      '› queued one',
      '• Mock Codex reply from account A.',
      '  Worked for <1s • 21:45',
      '›',
      '  gpt-5.4 default · ~/demo/repo · Say hello',
      '                                                                                              ⚠ 3 warnings · f2 to view'
    ],
    draft: 'use the hotfix branch',
    expected: 'draft'
  },
  {
    name: 'queuedTab',
    agent: 'codex',
    lines: [
      '• Queued follow-up inputs',
      '  ↳ also rename the flag',
      '    shift+← edit last queued message',
      '› Ask Codex to do anything',
      '  gpt-5.4 default · ~/demo/repo · Say hello',
      '  ← for agents · esc to interrupt                                                             ⚠ 3 warnings · f2 to view'
    ],
    draft: null,
    expected: 'draft'
  },
  {
    name: 'queuedTwo',
    agent: 'codex',
    lines: [
      '› QA-WORK first queued',
      '• Queued follow-up inputs',
      '  ↳ also rename the flag',
      '    shift+← edit last queued message',
      '› Ask Codex to do anything',
      '  gpt-5.4 default · ~/demo/repo · Say hello',
      '  ← for agents · esc to interrupt                                                             ⚠ 3 warnings · f2 to view'
    ],
    draft: null,
    expected: 'draft'
  },
  {
    name: 'noAmendUp',
    agent: 'claude',
    lines: [
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and always allow access to ~/demo/repo from this project',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No, use the hotfix branch',
      ' tab to amend · esc to cancel'
    ],
    draft: null,
    expected: 'draft'
  },
  {
    name: 'twoNotesCtrlN',
    agent: 'codex',
    lines: [
      '  Question 2/2 (2 unanswered)',
      '  Which target should I use?',
      '  › 1. main               The default branch',
      '    2. release            The release branch',
      '    3. None of the above  Optionally, add details in notes (tab)',
      '  tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt'
    ],
    draft: null,
    expected: 'draft'
  },
  {
    name: 'edit',
    agent: 'claude',
    lines: [
      ' Do you want to create notes.txt?',
      ' ❯ 1. Yes',
      '   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)',
      '   3. No',
      ' tab to amend · esc to cancel'
    ],
    draft: null,
    expected: null
  },
  {
    name: 'editWithDirectory',
    agent: 'claude',
    lines: [
      ' Do you want to create notes.txt?',
      ' ❯ 1. Yes',
      '   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this',
      '      session; Yes, and always allow access to ~/demo/repo',
      '      for this session (shift+tab)',
      '   3. No',
      ' tab to amend · esc to cancel'
    ],
    draft: null,
    expected: null
  },
  {
    name: 'multiPlain',
    agent: 'claude',
    lines: [
      '  Ask · Checks',
      '  Which checks should I run?',
      '  ❯ 1. [ ] lint',
      '           Lint',
      '    2. [ ] types',
      '           Types',
      '    3. [ ] Type something else',
      '       Submit',
      '  ↑/↓ to navigate · space to toggle · esc to cancel'
    ],
    draft: null,
    expected: null
  },
  {
    name: 'multi',
    agent: 'claude',
    lines: [
      '  Ask · Checks',
      '  Which checks should I run?',
      '  ❯ 1. [✔] lint',
      '           Lint',
      '    2. [ ] types',
      '           Types',
      '    3. [ ] Type something else',
      '       Submit',
      '  ↑/↓ to navigate · space to toggle · esc to cancel'
    ],
    draft: null,
    expected: 'draft'
  }
] as const
