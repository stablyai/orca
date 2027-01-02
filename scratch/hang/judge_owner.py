"""Applies the part "Who owns the profile" of RULE.md to the raw files. Usage: judge_owner.py <dir>"""
import glob, json, os, sys
from judge import rows

def judge(directory):
    events = rows(f'{directory}/events.jsonl')
    one = lambda kind: next((e for e in events if e['kind'] == kind), None)
    bad = ['fault: ' + e['error'][:200] for e in events if e['kind'] == 'fault']
    asked, resumed, again, lock = [e for e in events if e['kind'] == 'asked'], one('resumed'), one('started-again'), one('lock')
    if len(asked) != 45 or not again: bad.append(f'{len(asked)} of 45 questions')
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
    facts = {'questions': len(asked), 'WRONGLY LET GO': lost, 'other': late, 'bad': bad, 'runtime file': (lock or {}).get('runtime_file')}
    return 'FAIL' if lost or late and not bad else 'INVALID' if bad else 'PASS', facts

if __name__ == '__main__':
    for d in sorted(glob.glob(sys.argv[1] + '/owner_*')):
        verdict, facts = judge(d)
        print(f'{verdict:8} {os.path.basename(d):20} {json.dumps(facts)}')
