// The web twin: the iOS picker is an @expo/ui native view the web build stubs to its children,
// which draws the options and no menu. This one is a list of pressable rows over the same
// selection logic — single choice replaces, multiple toggles in and out.
import { ChoicePickerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React, { useRef, useState } from "react";
import { Pressable, Text, useColorScheme, View, type ViewProps } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

type ChoiceOption = {
  label: string;
  value: string;
};

function normalizeOptions(options: unknown): ChoiceOption[] {
  return Array.isArray(options)
    ? options.filter(
        (option): option is ChoiceOption =>
          option !== null &&
          typeof option === "object" &&
          typeof (option as ChoiceOption).label === "string" &&
          typeof (option as ChoiceOption).value === "string",
      )
    : [];
}

function selectedValues(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export const ChoicePicker = createReactComponent(
  ChoicePickerApi,
  ({ props }) => {
    const colorScheme = useColorScheme();
    const [lightAccent, darkAccent] = useCSSVariable([
      "--color-a2ui-primary",
      "--color-a2ui-dark-primary",
    ]);
    const [lightBorder, darkBorder] = useCSSVariable([
      "--color-a2ui-border",
      "--color-a2ui-dark-border",
    ]);
    const options = normalizeOptions(props.options);
    const multiple = props.variant === "multipleSelection";
    const selection = selectedValues(props.value);
    const validationMessage = props.validationErrors?.[0];
    const accentColor = String(colorScheme === "dark" ? darkAccent : lightAccent);
    const borderColor = String(colorScheme === "dark" ? darkBorder : lightBorder);

    // Multiple selection toggles: a selected option leaves the list, an unselected one joins.
    // The empty-string value is a legal option; only a null selection means no change.
    const handleSelectionChange = (nextSelection: string | null) => {
      if (nextSelection === null) return;
      if (multiple) {
        props.setValue(
          selection.includes(nextSelection)
            ? selection.filter((entry) => entry !== nextSelection)
            : [...selection, nextSelection],
        );
      } else {
        props.setValue([nextSelection]);
      }
    };

    // Radio-group keyboard: roving focus, arrows move and select, Space or Enter acts on the
    // focused row. RN-web handles Space activation only for button roles, so the group owns it.
    // Focus rides the option value, so a shrinking option list cannot strand the index.
    const [focusValue, setFocusValue] = useState<string | null>(null);
    const focusIndex = Math.max(
      0,
      options.findIndex((option) => option.value === focusValue)
    );
    const rowRefs = useRef<Array<{ focus?: () => void } | null>>([]);
    const onGroupKeyDown = (event: { key?: string; preventDefault: () => void }): void => {
      if (options.length === 0) return;
      let next: number;
      switch (event.key) {
        case "ArrowDown":
        case "ArrowRight":
          next = (focusIndex + 1) % options.length;
          break;
        case "ArrowUp":
        case "ArrowLeft":
          next = (focusIndex - 1 + options.length) % options.length;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = options.length - 1;
          break;
        case " ":
        case "Enter":
          next = focusIndex;
          break;
        default:
          return;
      }
      const target = options[next];
      if (target === undefined) return;
      event.preventDefault();
      setFocusValue(target.value);
      handleSelectionChange(target.value);
      rowRefs.current[next]?.focus?.();
    };
    const groupA11y = {
      onKeyDown: onGroupKeyDown,
      role: multiple ? "group" : "radiogroup",
      "aria-label": props.label
    } as unknown as ViewProps;

    return (
      <View className="m-a2ui-leaf w-full gap-1">
        {props.label ? (
          <Text className="text-sm font-semibold text-a2ui-text dark:text-a2ui-dark-text">
            {props.label}
          </Text>
        ) : null}
        <View className="gap-1" {...groupA11y}>
          {options.map((option, index) => {
            const selected = selection.includes(option.value);
            return (
              <Pressable
                key={option.value}
                onPress={() => handleSelectionChange(option.value)}
                accessibilityRole={multiple ? "checkbox" : "radio"}
                accessibilityState={{ checked: selected, selected }}
                aria-checked={selected}
                aria-selected={selected}
                tabIndex={index === focusIndex ? 0 : -1}
                ref={(node) => {
                  rowRefs.current[index] = node as { focus?: () => void } | null;
                }}
                onFocus={() => setFocusValue(option.value)}
                className="flex-row items-center gap-2 rounded-lg border px-3 py-2"
                style={{ borderColor: selected ? accentColor : borderColor }}
              >
                <View
                  className="h-4 w-4 rounded-full border-2"
                  style={{
                    borderColor: accentColor,
                    backgroundColor: selected ? accentColor : "transparent",
                  }}
                />
                <Text className="text-sm text-a2ui-text dark:text-a2ui-dark-text">
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {validationMessage ? (
          <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
            {validationMessage}
          </Text>
        ) : null}
      </View>
    );
  },
);