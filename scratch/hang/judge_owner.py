"""Applies the part "Who owns the profile" of RULE.md to the raw files. Usage: judge_owner.py <dir>"""
import glob, json, os, sys
from judge import finish, rows

ASKED_CLEAR = {'dead, number reused, past the window', 'dead, number reused, lock whole again'}

def judge(directory):
    events = rows(f'{directory}/events.jsonl')
    one = lambda kind: next((e for e in events if e['kind'] == kind), None)
    bad = ['fault: ' + e['error'][:200] for e in events if e['kind'] == 'fault']
    asked, resumed, again, lock = [e for e in events if e['kind'] == 'asked'], one('resumed'), one('started-again'), one('lock')
    if len(asked) != 47 or not again: bad.append(f'{len(asked)} of 47 questions')
    if {e['name'] for e in asked if e['want'] == 'CLEAR'} != ASKED_CLEAR: bad.append('a CLEAR question was not asked')
    taken = [e for e in events if e['kind'] == 'reused']
    if len(taken) != 2 or not taken[1].get('pid') or taken[1]['gap'] < 3 or not taken[1]['lock_same']: bad.append('the number was not reused 3 s or more after the last refresh')
    lost, late, unanswered = [], [], []
    for e in asked:
        for copy in ('bun', 'node'):
            word = (e.get(copy) or '').split(' ')[0]
            where = f"{e['name']} ({copy}): {word}"
            if word not in ('LIVE', 'CLEAR', 'UNVERIFIABLE'): unanswered.append(where)
            elif e['want'] != 'CLEAR' and word == 'CLEAR': lost.append(where)
            elif e['want'] != 'KEPT' and word != e['want']: late.append(where)
        age = e['lock_age']
        if 'fresh' not in e['name'] and e['name'] != 'alive' and age < 300: bad.append(f"{e['name']}: lock only {age} s old")
        if e.get('shifted') is False: bad.append('the other time namespace changed nothing')
    if unanswered: bad.append({'no answer': unanswered})
    if resumed and not (resumed['same'] and resumed['ok'] and resumed['fresh']): lost.append('the paused server did not go on')
    if again and not (again['outcome'] == 'started' and again['ok'] and len(again['alive']) == 1 and again['other']): late.append({'started again': again})
    facts = {'questions': len(asked), 'gaps': [e.get('gap') for e in taken], 'CLEAR': sum((e.get(c) or '').startswith('CLEAR') for e in asked for c in ('bun', 'node')), 'WRONGLY LET GO': lost, 'other': late, 'bad': bad, 'runtime file': (lock or {}).get('runtime_file')}
    return 'FAIL' if lost or late and not bad else 'INVALID' if bad else 'PASS', facts

if __name__ == '__main__':
    verdicts = {}
    for d in sorted(glob.glob(sys.argv[1] + '/owner_*')):
        verdict, facts = judge(d)
        verdicts[os.path.basename(d)] = verdict
        print(f'{verdict:8} {os.path.basename(d):20} {json.dumps(facts)}')
    finish(verdicts, sys.argv[2:])
