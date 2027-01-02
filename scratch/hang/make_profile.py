"""A large profile in the single-file format the server upgrades from (no profile-state.db beside it). Synthetic text only."""
import json, random, sys
path, megabytes = sys.argv[1], int(sys.argv[2])
rng = random.Random(7)
words = ['build', 'test', 'deploy', 'check', 'retry', 'cache', 'branch', 'merge', 'queue', 'report', 'green', 'failed']
SIZE, RUNS = 16000, 100
automations, runs = [], []
at = 1780000000000
for a in range(max(1, megabytes * 1000000 // (SIZE * RUNS))):
    aid = f'auto-{a:05d}'
    automations.append({'id': aid, 'name': f'Nightly {a}', 'prompt': 'Summarize the build', 'agentId': 'claude',
        'projectId': f'repo-{a % 20}', 'executionTargetType': 'local', 'executionTargetId': 'local',
        'schedulerOwner': 'local_host_service', 'workspaceMode': 'existing', 'workspaceId': None, 'baseBranch': None,
        'timezone': 'UTC', 'rrule': 'FREQ=DAILY;BYHOUR=3;BYMINUTE=0', 'dtstart': at, 'enabled': False,
        'nextRunAt': at, 'missedRunPolicy': 'run_once_within_grace', 'missedRunGraceMinutes': 60,
        'createdAt': at, 'updatedAt': at})
    for r in range(RUNS):
        text = ' '.join(rng.choices(words, k=40))
        text = ''.join(f'{i:04d} {text[i % 50:]}\n' for i in range(SIZE // 230))
        runs.append({'id': f'{aid}-run-{r}', 'automationId': aid, 'title': f'Nightly {a} #{r}', 'scheduledFor': at + r * 86400000,
            'status': 'completed', 'trigger': 'scheduled', 'workspaceId': None, 'sessionKind': 'terminal', 'chatSessionId': None,
            'terminalSessionId': None, 'outputSnapshot': {'format': 'plain_text', 'content': text, 'capturedAt': at, 'truncated': False},
            'usage': None, 'error': None, 'startedAt': at, 'dispatchedAt': at, 'createdAt': at, 'runNumber': r + 1})
with open(path, 'w') as f:
    json.dump({'schemaVersion': 1, 'repos': [], 'worktreeMeta': {}, 'settings': {}, 'ui': {}, 'sshTargets': [],
               'automations': automations, 'automationRuns': runs}, f)
