import { ChoicePickerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Host, Picker, Text as SwiftText } from "@expo/ui/swift-ui";
import { pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";
import { Text, useColorScheme, View } from "react-native";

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
    const options = normalizeOptions(props.options);
    const multiple = props.variant === "multipleSelection";
    const selection = selectedValues(props.value);
    const validationMessage = props.validationErrors?.[0];

    // Multiple selection toggles: a selected option leaves the list, an unselected one joins.
    // The menu's selection prop stays a single display anchor; the data model holds the list.
    const handleSelectionChange = (nextSelection: string | null) => {
      if (!nextSelection) return;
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

    return (
      <View className="m-a2ui-leaf w-full gap-1">
        <Host
          colorScheme={colorScheme === "dark" ? "dark" : "light"}
          matchContents={{ vertical: true }}
        >
          <Picker
            label={props.label}
            selection={selection[0] ?? null}
            onSelectionChange={handleSelectionChange}
            modifiers={[pickerStyle("menu")]}
          >
            {options.map((option) => (
              <SwiftText key={option.value} modifiers={[tag(option.value)]}>
                {option.label}
              </SwiftText>
            ))}
          </Picker>
        </Host>
        {validationMessage ? (
          <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
            {validationMessage}
          </Text>
        ) : null}
      </View>
    );
  },
);
